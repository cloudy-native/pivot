import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CertStack } from "../lib/cert-stack";
import { STAGES, Stage, stageDomain } from "../lib/config";
import { RelayStack } from "../lib/relay-stack";

function fakeDir(file: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "relay-"));
  writeFileSync(path.join(dir, file), "x");
  return dir;
}

function synth(stage: Stage, region = "us-east-1", domainName?: string): Template {
  const app = new App();
  const stack = new RelayStack(app, `Pivot-${stage}`, {
    env: { account: "111111111111", region },
    cfg: STAGES[stage],
    apiCodeDir: fakeDir("bootstrap"),
    workerCodeDir: fakeDir("bootstrap"),
    opsCodeDir: fakeDir("bootstrap"),
    importerCodeDir: fakeDir("bootstrap"),
    siteDir: fakeDir("index.html"),
    domainName,
  });
  return Template.fromStack(stack);
}

describe("RelayStack", () => {
  const dev = synth("dev");
  const prod = synth("prod");

  it("names account-global CloudFront resources per stage and region", () => {
    // OACs and CloudFront Functions are global: the same stage deployed to two
    // regions of one account must not reuse a name.
    const names = (t: Template) => [
      ...Object.values(t.findResources("AWS::CloudFront::OriginAccessControl")).map(
        (r) => r.Properties.OriginAccessControlConfig.Name,
      ),
      ...Object.values(t.findResources("AWS::CloudFront::Function")).map((r) => r.Properties.Name),
    ];
    const east = names(dev);
    const bkk = names(synth("dev", "ap-southeast-7"));
    assert.equal(east.length, 2);
    assert.ok(east.includes("pivot-dev-us-east-1-site"));
    for (const n of bkk) assert.ok(!east.includes(n), `${n} collides across regions`);
  });

  it("runs app Lambdas as Rust on arm64", () => {
    dev.resourcePropertiesCountIs(
      "AWS::Lambda::Function",
      { Runtime: "provided.al2023", Architectures: ["arm64"], Handler: "bootstrap" },
      4,
    );
  });

  it("has nothing that bills while idle", () => {
    for (const t of [dev, prod]) {
      for (const type of [
        "AWS::EC2::NatGateway",
        "AWS::EC2::InternetGateway",
        "AWS::EC2::VPCEndpoint",
        "AWS::RDS::DBProxy",
        "AWS::KMS::Key",
        "AWS::ElastiCache::CacheCluster",
      ]) {
        t.resourceCountIs(type, 0);
      }
      // No provisioned concurrency anywhere.
      assert.equal(Object.keys(t.findResources("AWS::Lambda::Alias")).length, 0);
    }
  });

  it("runs Aurora Serverless v2 at 0 ACU with auto-pause and the Data API", () => {
    for (const [t, pause] of [
      [dev, 300],
      [prod, 1800],
    ] as const) {
      t.hasResourceProperties("AWS::RDS::DBCluster", {
        Engine: "aurora-postgresql",
        EnableHttpEndpoint: true,
        StorageEncrypted: true,
        DeletionProtection: true,
        BackupRetentionPeriod: 35,
        ServerlessV2ScalingConfiguration: Match.objectLike({ MinCapacity: 0, SecondsUntilAutoPause: pause }),
      });
      t.hasResourceProperties("AWS::RDS::DBInstance", { DBInstanceClass: "db.serverless" });
      t.resourceCountIs("Custom::Trigger", 1);
    }
    dev.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "pivot-dev-ops",
      Environment: { Variables: Match.objectLike({ ALLOW_DEMO_RESET: "true" }) },
    });
    prod.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "pivot-prod-ops",
      Environment: { Variables: Match.objectLike({ ALLOW_DEMO_RESET: "false" }) },
    });
    for (const t of [dev, prod]) {
      t.hasResource("AWS::RDS::DBCluster", { DeletionPolicy: "Snapshot", UpdateReplacePolicy: "Snapshot" });
    }
  });

  it("exports all data nightly to a versioned bucket that outlives the stack", () => {
    for (const [t, keep] of [
      [dev, 90],
      [prod, 365],
    ] as const) {
      t.hasResource("AWS::S3::Bucket", {
        DeletionPolicy: "Retain",
        UpdateReplacePolicy: "Retain",
        Properties: Match.objectLike({
          VersioningConfiguration: { Status: "Enabled" },
          LifecycleConfiguration: {
            Rules: [
              Match.objectLike({
                ExpirationInDays: keep,
                NoncurrentVersionExpiration: { NoncurrentDays: 30 },
                Status: "Enabled",
              }),
            ],
          },
        }),
      });
      t.hasResourceProperties("AWS::Events::Rule", {
        ScheduleExpression: "cron(0 19 * * ? *)",
        Targets: [Match.objectLike({ Input: JSON.stringify({ action: "export" }) })],
      });
      t.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: Match.stringLikeRegexp("^pivot-(dev|prod)-ops$"),
        Timeout: 600,
        Environment: { Variables: Match.objectLike({ BACKUP_BUCKET: Match.anyValue() }) },
      });
    }
  });

  it("fronts the API with a throttled HTTP API: public health, JWT everywhere else", () => {
    dev.resourceCountIs("AWS::ApiGatewayV2::Api", 1);
    dev.hasResourceProperties("AWS::ApiGatewayV2::Route", {
      RouteKey: "GET /api/health",
      AuthorizationType: "NONE",
    });
    for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      dev.hasResourceProperties("AWS::ApiGatewayV2::Route", {
        RouteKey: `${m} /api/{proxy+}`,
        AuthorizationType: "JWT",
      });
    }
    // MCP checks a personal access token in the Lambda instead.
    for (const m of ["GET", "POST", "DELETE"]) {
      dev.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: `${m} /mcp`, AuthorizationType: "NONE" });
    }
    dev.hasResourceProperties("AWS::ApiGatewayV2::Authorizer", { AuthorizerType: "JWT" });
    prod.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      DefaultRouteSettings: { ThrottlingRateLimit: 100, ThrottlingBurstLimit: 200 },
    });
  });

  it("routes relay.* events to the work queue with a DLQ", () => {
    dev.hasResourceProperties("AWS::Events::EventBus", { Name: "pivot-dev" });
    dev.hasResourceProperties("AWS::Events::Rule", {
      EventPattern: { source: [{ prefix: "relay." }] },
    });
    dev.hasResourceProperties("AWS::SQS::Queue", {
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
    });
    dev.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      FunctionResponseTypes: ["ReportBatchItemFailures"],
    });
  });

  it("serves the SPA privately via CloudFront and proxies /api/*", () => {
    dev.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true }),
    });
    dev.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        PriceClass: "PriceClass_100",
        CacheBehaviors: [
          Match.objectLike({ PathPattern: "/api/*" }),
          Match.objectLike({ PathPattern: "/mcp" }),
        ],
      }),
    });
    dev.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
  });

  it("has a Cognito pool with passkeys and optional TOTP, and a public SPA client", () => {
    dev.hasResourceProperties("AWS::Cognito::UserPool", {
      UserPoolTier: "ESSENTIALS",
      MfaConfiguration: "OPTIONAL",
      EnabledMfas: ["SOFTWARE_TOKEN_MFA"],
      Policies: Match.objectLike({
        SignInPolicy: { AllowedFirstAuthFactors: ["PASSWORD", "WEB_AUTHN"] },
      }),
      WebAuthnRelyingPartyID: { "Fn::GetAtt": [Match.stringLikeRegexp("Cdn"), "DomainName"] },
      UsernameAttributes: ["email"],
    });
    dev.hasResourceProperties("AWS::Cognito::UserPoolClient", {
      GenerateSecret: false,
      AllowedOAuthFlows: Match.absent(),
      ExplicitAuthFlows: Match.arrayWith(["ALLOW_USER_SRP_AUTH", "ALLOW_USER_AUTH"]),
    });
    prod.hasResourceProperties("AWS::Cognito::UserPool", { DeletionProtection: "ACTIVE" });
  });

  it("answers on its CloudFront address without a domain", () => {
    dev.resourceCountIs("AWS::Route53::RecordSet", 0);
    dev.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({ Aliases: Match.absent() }),
    });
    assert.ok(!dev.toJSON().Parameters.HostedZoneId);
  });

  it("answers at its own domain in any region, and ties passkeys to it", () => {
    const t = synth("dev", "ap-southeast-7", "pivot.example.com");
    t.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        Aliases: ["pivot.example.com"],
        ViewerCertificate: Match.objectLike({ AcmCertificateArn: { Ref: "CertificateArn" } }),
      }),
    });
    for (const Type of ["A", "AAAA"]) {
      t.hasResourceProperties("AWS::Route53::RecordSet", {
        Type,
        Name: "pivot.example.com.",
        HostedZoneId: { Ref: "HostedZoneId" },
      });
    }
    t.hasResourceProperties("AWS::Cognito::UserPool", { WebAuthnRelyingPartyID: "pivot.example.com" });
    const urls = Object.entries(t.findOutputs("*")).filter(([k]) => k.includes("WebUrl"));
    assert.deepEqual(urls.map(([, o]) => o.Value), ["https://pivot.example.com"]);
  });

  it("makes the certificate in its own stack, validated in the given zone", () => {
    const t = Template.fromStack(
      new CertStack(new App(), "Cert", {
        env: { account: "111111111111", region: "us-east-1" },
        domainName: "pivot.example.com",
      }),
    );
    t.hasResourceProperties("AWS::CertificateManager::Certificate", {
      DomainName: "pivot.example.com",
      DomainValidationOptions: [{ DomainName: "pivot.example.com", HostedZoneId: { Ref: "HostedZoneId" } }],
    });
    t.hasOutput("CertificateArn", {});
  });

  it("reads each stage's domain from its own setting", () => {
    const env = { PIVOT_DOMAIN_PROD: " Pivot.Example.com ", PIVOT_DOMAIN_DEV: "none" };
    assert.equal(stageDomain("prod", env), "pivot.example.com");
    assert.equal(stageDomain("dev", env), undefined);
    assert.equal(stageDomain("dev", {}), undefined);
    assert.throws(() => stageDomain("prod", { PIVOT_DOMAIN_PROD: "https://pivot.example.com" }), /PIVOT_DOMAIN_PROD/);
  });

  it("runs the Jira importer from its own queue, with a sealing key the API can read", () => {
    dev.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1,
      FunctionResponseTypes: ["ReportBatchItemFailures"],
      ScalingConfig: { MaximumConcurrency: 2 },
    });
    dev.hasResourceProperties("AWS::SQS::Queue", {
      VisibilityTimeout: 1800,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
    });
    dev.hasResourceProperties("AWS::SecretsManager::Secret", {
      GenerateSecretString: { PasswordLength: 64, ExcludePunctuation: true },
    });
    // The API gets the queue URL and secret ARN.
    dev.hasResourceProperties("AWS::Lambda::Function", {
      Description: "Pivot API (dev)",
      Environment: {
        Variables: Match.objectLike({
          IMPORT_QUEUE_URL: Match.anyValue(),
          JIRA_SEAL_SECRET_ARN: Match.anyValue(),
        }),
      },
    });
  });

  it("retains the site bucket in prod only, and backups everywhere", () => {
    const policies = (t: Template) =>
      Object.values(t.findResources("AWS::S3::Bucket"))
        .map((b) => b.DeletionPolicy)
        .sort();
    assert.deepEqual(policies(prod), ["Retain", "Retain"]);
    assert.deepEqual(policies(dev), ["Delete", "Retain"]);
  });
  it("leaves subnet AZs to CloudFormation (no hardcoded AZ names)", () => {
    const subnets = Object.values(dev.findResources("AWS::EC2::Subnet"));
    assert.equal(subnets.length, 2);
    subnets.forEach((s, i) => {
      assert.deepEqual(s.Properties.AvailabilityZone, { "Fn::Select": [i, { "Fn::GetAZs": "" }] });
    });
  });
});
