import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CertStack } from "../lib/cert-stack";
import { appConfig, appDomain, dbSize, plan, region, reserveApi, signUps, stackName, type DbNames, type DbSize, type Plan, type SignUps } from "../lib/config";
import { PivotStack } from "../lib/pivot-stack";

function fakeDir(file: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pivot-"));
  writeFileSync(path.join(dir, file), "x");
  return dir;
}

function synth(
  name = "Pivot",
  region = "us-east-1",
  domainName?: string,
  size?: DbSize,
  names?: DbNames,
  p?: Plan,
  s?: SignUps,
): Template {
  const app = new App();
  const stack = new PivotStack(app, name, {
    env: { account: "111111111111", region },
    cfg: appConfig(name, size, names, p, s),
    apiCodeDir: fakeDir("bootstrap"),
    workerCodeDir: fakeDir("bootstrap"),
    opsCodeDir: fakeDir("bootstrap"),
    importerCodeDir: fakeDir("bootstrap"),
    liveCodeDir: fakeDir("bootstrap"),
    siteDir: fakeDir("index.html"),
    domainName,
  });
  return Template.fromStack(stack);
}

describe("PivotStack", () => {
  const t = synth();

  it("names account-global CloudFront resources per stack and region", () => {
    // OACs and CloudFront Functions are global: the same stack in two regions of
    // one account, or a second copy in one region, must not reuse a name.
    const names = (t: Template) => [
      ...Object.values(t.findResources("AWS::CloudFront::OriginAccessControl")).map(
        (r) => r.Properties.OriginAccessControlConfig.Name,
      ),
      ...Object.values(t.findResources("AWS::CloudFront::Function")).map((r) => r.Properties.Name),
    ];
    const east = names(t);
    assert.equal(east.length, 2);
    assert.ok(east.includes("pivot-us-east-1-site"));
    for (const other of [synth("Pivot", "ap-southeast-7"), synth("Pivot-test")]) {
      for (const n of names(other)) assert.ok(!east.includes(n), `${n} collides`);
    }
  });

  it("runs app Lambdas as Rust on arm64", () => {
    t.resourcePropertiesCountIs(
      "AWS::Lambda::Function",
      { Runtime: "provided.al2023", Architectures: ["arm64"], Handler: "bootstrap" },
      5,
    );
  });

  it("has nothing that bills while idle", () => {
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
  });

  it("runs Aurora Serverless v2 at 0 ACU with auto-pause and the Data API", () => {
    t.hasResource("AWS::RDS::DBCluster", {
      DeletionPolicy: "Snapshot",
      UpdateReplacePolicy: "Snapshot",
      Properties: Match.objectLike({
        Engine: "aurora-postgresql",
        EnableHttpEndpoint: true,
        StorageEncrypted: true,
        DeletionProtection: true,
        BackupRetentionPeriod: 35,
        ServerlessV2ScalingConfiguration: { MinCapacity: 0, MaxCapacity: 4, SecondsUntilAutoPause: 1800 },
      }),
    });
    t.hasResourceProperties("AWS::RDS::DBInstance", { DBInstanceClass: "db.serverless" });
    t.resourceCountIs("Custom::Trigger", 1);
  });

  it("changes only the scaling range between database sizes, so the cluster is never replaced", () => {
    const scaling = (size: DbSize) => {
      const json = synth("Pivot", "us-east-1", undefined, size).toJSON();
      const cluster: any = Object.values(json.Resources).find((r: any) => r.Type === "AWS::RDS::DBCluster");
      const { ServerlessV2ScalingConfiguration: range, ...rest } = cluster.Properties;
      return { range, rest };
    };
    const [nano, small, large] = (["nano", "small", "large"] as const).map(scaling);
    assert.deepEqual(nano.range, { MinCapacity: 0, MaxCapacity: 1, SecondsUntilAutoPause: 300 });
    assert.deepEqual(small.range, { MinCapacity: 0, MaxCapacity: 2, SecondsUntilAutoPause: 900 });
    assert.deepEqual(large.range, { MinCapacity: 0, MaxCapacity: 4, SecondsUntilAutoPause: 1800 });
    assert.deepEqual(nano.rest, large.rest);
    assert.deepEqual(small.rest, large.rest);
  });

  it("reads the database size from the settings, large unless told otherwise", () => {
    assert.equal(dbSize({}), "large");
    assert.equal(dbSize({ STEPHEN_DB_SIZE: "" }), "large");
    assert.equal(dbSize({ STEPHEN_DB_SIZE: " Nano " }), "nano");
    for (const bad of ["medium", "toString"]) assert.throws(() => dbSize({ STEPHEN_DB_SIZE: bad }), /nano, small, large/);
  });

  it("serves the app with a Content-Security-Policy: own script only, connections to Cognito and the live socket, and a form to GitHub", () => {
    const policies = Object.values(t.findResources("AWS::CloudFront::ResponseHeadersPolicy"));
    assert.equal(policies.length, 1);
    const csp = JSON.stringify(
      policies[0].Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy,
    );
    for (const part of ["script-src 'self';", "object-src 'none'", "frame-ancestors 'none'", "https://cognito-idp.us-east-1.amazonaws.com", "wss://", "form-action 'self' https://github.com;"]) {
      assert.ok(csp.includes(part), part);
    }
    assert.ok(!/script-src[^;]*unsafe/.test(csp), csp);
    const dist = Object.values(t.findResources("AWS::CloudFront::Distribution"))[0];
    assert.ok(dist.Properties.DistributionConfig.DefaultCacheBehavior.ResponseHeadersPolicyId.Ref, "the app uses it");
  });

  it("reads the plan from the settings, own unless told otherwise", () => {
    assert.equal(plan({}), "own");
    assert.equal(plan({ STEPHEN_PLAN: " Free " }), "free");
    assert.throws(() => plan({ STEPHEN_PLAN: "pro" }), /own or free/);
  });

  it("caps a Free stack: the plan reaches the API and ops Lambdas, concurrency is reserved, exports last 35 days", () => {
    const plans = (tpl: Template) =>
      Object.values(tpl.findResources("AWS::Lambda::Function"))
        .map((f) => [f.Properties.Environment?.Variables?.PIVOT_PLAN, f.Properties.ReservedConcurrentExecutions])
        .filter(([p]) => p);
    assert.deepEqual(plans(t).sort(), [["own", undefined], ["own", undefined]]);
    const free = synth("Pivot-hosted", "us-east-1", undefined, "small", undefined, "free");
    assert.deepEqual(plans(free).sort(), [["free", undefined], ["free", 20]]);
    assert.equal(appConfig("Stephen", "nano", undefined, "free", "closed", reserveApi({ PIVOT_API_RESERVE: "none" })).apiConcurrency, undefined);
    assert.equal(appConfig("Stephen", "nano", undefined, "free", "closed", reserveApi({})).apiConcurrency, 20);
    const days = (tpl: Template) =>
      JSON.stringify(tpl.findResources("AWS::S3::Bucket")).match(/"ExpirationInDays":(\d+)/)?.[1];
    assert.equal(days(t), "365");
    assert.equal(days(free), "35");
  });

  it("never allows the demo reset, which would wipe real data", () => {
    for (const [id, f] of Object.entries(t.findResources("AWS::Lambda::Function"))) {
      assert.ok(!f.Properties.Environment?.Variables?.ALLOW_DEMO_RESET, id);
    }
  });

  it("exports all data nightly to a versioned bucket that outlives the stack", () => {
    t.hasResource("AWS::S3::Bucket", {
      DeletionPolicy: "Retain",
      UpdateReplacePolicy: "Retain",
      Properties: Match.objectLike({
        VersioningConfiguration: { Status: "Enabled" },
        LifecycleConfiguration: {
          Rules: [
            Match.objectLike({
              ExpirationInDays: 365,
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
      FunctionName: "pivot-ops",
      Timeout: 600,
      Environment: { Variables: Match.objectLike({ PIVOT_NAME: "pivot", BACKUP_BUCKET: Match.anyValue() }) },
    });
  });

  it("fronts the API with a throttled HTTP API: public health, JWT everywhere else", () => {
    t.resourcePropertiesCountIs("AWS::ApiGatewayV2::Api", { ProtocolType: "HTTP" }, 1);
    t.hasResourceProperties("AWS::ApiGatewayV2::Route", {
      RouteKey: "GET /api/health",
      AuthorizationType: "NONE",
    });
    for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      t.hasResourceProperties("AWS::ApiGatewayV2::Route", {
        RouteKey: `${m} /api/{proxy+}`,
        AuthorizationType: "JWT",
      });
    }
    // MCP checks a personal access token in the Lambda instead.
    for (const m of ["GET", "POST", "DELETE"]) {
      t.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: `${m} /mcp`, AuthorizationType: "NONE" });
    }
    // So does OAuth for MCP clients, which have no token yet, and webhooks, which are signed.
    for (const r of ["GET /.well-known/{proxy+}", "POST /oauth/register", "POST /oauth/token", "POST /hooks/{proxy+}"]) {
      t.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: r, AuthorizationType: "NONE" });
    }
    t.hasResourceProperties("AWS::ApiGatewayV2::Authorizer", { AuthorizerType: "JWT" });
    t.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      DefaultRouteSettings: { ThrottlingRateLimit: 100, ThrottlingBurstLimit: 200 },
    });
  });

  it("builds with the names a live database has, and won't deploy over another", () => {
    const live = synth("Pivot", "us-east-1", undefined, undefined, { name: "first", admin: "first_admin" });
    for (const [template, name, admin] of [[t, "pivot", "pivot_admin"], [live, "first", "first_admin"]] as const) {
      template.hasResourceProperties("AWS::RDS::DBCluster", { DatabaseName: name });
      template.hasResourceProperties("AWS::SecretsManager::Secret", {
        GenerateSecretString: Match.objectLike({ SecretStringTemplate: JSON.stringify({ username: admin }) }),
      });
      const rules = JSON.stringify(template.toJSON().Rules);
      assert.ok(rules.includes(JSON.stringify({ "Fn::Equals": [{ Ref: "DatabaseName" }, name] })), rules);
    }
    // No default: CloudFormation asks for it, or uses the one from the last deploy.
    assert.equal(live.toJSON().Parameters.DatabaseName.Default, undefined);
  });

  it("routes pivot.* events to the work queue with a DLQ", () => {
    t.hasResourceProperties("AWS::Events::EventBus", { Name: "pivot" });
    t.hasResourceProperties("AWS::Events::Rule", {
      EventPattern: { source: [{ prefix: "pivot." }] },
    });
    t.hasResourceProperties("AWS::SQS::Queue", {
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
    });
    t.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      FunctionResponseTypes: ["ReportBatchItemFailures"],
    });
  });

  it("serves the SPA privately via CloudFront and proxies /api/*", () => {
    t.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true }),
    });
    t.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        PriceClass: "PriceClass_100",
        CacheBehaviors: [
          Match.objectLike({ PathPattern: "/api/*" }),
          Match.objectLike({ PathPattern: "/mcp" }),
          Match.objectLike({ PathPattern: "/.well-known/*" }),
          Match.objectLike({ PathPattern: "/oauth/register" }),
          Match.objectLike({ PathPattern: "/oauth/token" }),
          Match.objectLike({ PathPattern: "/hooks/*" }),
        ],
      }),
    });
    t.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
  });

  it("has a Cognito pool with passkeys and optional TOTP, and a public SPA client", () => {
    t.hasResourceProperties("AWS::Cognito::UserPool", {
      UserPoolTier: "ESSENTIALS",
      MfaConfiguration: "OPTIONAL",
      EnabledMfas: ["SOFTWARE_TOKEN_MFA"],
      Policies: Match.objectLike({
        SignInPolicy: { AllowedFirstAuthFactors: ["PASSWORD", "WEB_AUTHN"] },
      }),
      WebAuthnRelyingPartyID: { "Fn::GetAtt": [Match.stringLikeRegexp("Cdn"), "DomainName"] },
      UsernameAttributes: ["email"],
    });
    t.hasResourceProperties("AWS::Cognito::UserPoolClient", {
      GenerateSecret: false,
      AllowedOAuthFlows: Match.absent(),
      ExplicitAuthFlows: Match.arrayWith(["ALLOW_USER_SRP_AUTH", "ALLOW_USER_AUTH"]),
    });
    t.hasResourceProperties("AWS::Cognito::UserPool", { DeletionProtection: "ACTIVE" });
  });

  it("puts a firewall in front of a hosted stack, which blocks once sign-ups are open", () => {
    const acls = (tpl: Template): any[] =>
      Object.values(tpl.findResources("AWS::WAFv2::WebACL")).map((r) => r.Properties);
    assert.deepEqual(acls(t), []);
    assert.ok(!JSON.stringify(t.toJSON()).includes("PIVOT_EDGE_SECRET"));

    const free = synth("Pivot-hosted", "us-east-1", "app.example.com", undefined, undefined, "free");
    const open = synth("Pivot-hosted", "us-east-1", undefined, undefined, undefined, "free", "open");
    const limits = (tpl: Template) =>
      acls(tpl).flatMap((a) =>
        a.Rules.map((r: any) => [a.Scope, r.Name, r.Statement.RateBasedStatement.Limit, Object.keys(r.Action)[0]].join(" ")),
      );
    const counted = [
      "CLOUDFRONT oauth 100 Count",
      "CLOUDFRONT mcp 2000 Count",
      "CLOUDFRONT api 2000 Count",
      "CLOUDFRONT claude 10000 Count",
      "REGIONAL codes 20 Count",
      "REGIONAL cognito 300 Count",
    ];
    assert.deepEqual(limits(free), counted);
    assert.deepEqual(limits(open), counted.map((l) => l.replace("Count", "Block")));
    // CloudFormation wants the header's name under "Name", which the types don't check.
    assert.deepEqual(JSON.stringify(acls(free)).match(/"SingleHeader":\{[^}]*\}/g), Array(3).fill('"SingleHeader":{"Name":"x-amz-target"}'));
    // Both are in use: CloudFront's by the distribution, the other by the user pool.
    const [dist]: any[] = Object.values(free.findResources("AWS::CloudFront::Distribution"));
    assert.ok(dist.Properties.DistributionConfig.WebACLId);
    free.resourceCountIs("AWS::WAFv2::WebACLAssociation", 1);
    assert.throws(() => synth("Pivot-hosted", "eu-west-1", undefined, undefined, undefined, "free"), /must be in us-east-1/);
  });

  it("has CloudFront prove itself to a hosted stack's API, which starts asking only after CloudFront does it", () => {
    const free = synth("Pivot-hosted", "us-east-1", "app.example.com", undefined, undefined, "free");
    const [[distId, dist]]: any = Object.entries(free.findResources("AWS::CloudFront::Distribution"));
    const sent = dist.Properties.DistributionConfig.Origins.flatMap((o: any) => o.OriginCustomHeaders ?? []);
    const api: any = Object.values(free.findResources("AWS::Lambda::Function")).find(
      (f) => f.Properties.Environment?.Variables?.PIVOT_EDGE_SECRET,
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0].HeaderName, "x-stephen-edge");
    assert.deepEqual(sent[0].HeaderValue, api.Properties.Environment.Variables.PIVOT_EDGE_SECRET);
    assert.match(JSON.stringify(sent[0].HeaderValue), /resolve:secretsmanager/);
    assert.ok(api.DependsOn.includes(distId));
  });

  it("refuses sign-ups in Cognito unless the settings open them, on any plan", () => {
    assert.equal(signUps({}), "closed");
    assert.equal(signUps({ STEPHEN_SIGNUPS: "" }), "closed");
    assert.equal(signUps({ STEPHEN_SIGNUPS: " Open " }), "open");
    assert.throws(() => signUps({ STEPHEN_SIGNUPS: "yes" }), /closed or open/);

    const pool = (tpl: Template): any => Object.values(tpl.findResources("AWS::Cognito::UserPool"))[0].Properties;
    const free = synth("Pivot-hosted", "us-east-1", undefined, undefined, undefined, "free");
    const open = synth("Pivot", "us-east-1", undefined, undefined, undefined, undefined, "open");
    assert.equal(pool(t).AdminCreateUserConfig.AllowAdminCreateUserOnly, true);
    assert.equal(pool(free).AdminCreateUserConfig.AllowAdminCreateUserOnly, true);
    assert.equal(pool(open).AdminCreateUserConfig.AllowAdminCreateUserOnly, false);
    // The switch must not touch anything else about the pool: replacing it would lose every account.
    const rest = ({ AdminCreateUserConfig, ...others }: any) => others;
    assert.deepEqual(rest(pool(t)), rest(pool(open)));
  });

  it("answers on its CloudFront address without a domain", () => {
    t.resourceCountIs("AWS::Route53::RecordSet", 0);
    t.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({ Aliases: Match.absent() }),
    });
    assert.ok(!t.toJSON().Parameters.HostedZoneId);
  });

  it("answers at its own domain in any region, and ties passkeys to it", () => {
    const t = synth("Pivot", "ap-southeast-7", "pivot.example.com");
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
    // The address OAuth metadata names.
    t.hasResourceProperties("AWS::Lambda::Function", {
      Description: "Pivot API (pivot)",
      Environment: { Variables: Match.objectLike({ PIVOT_URL: "https://pivot.example.com" }) },
    });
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

  it("reads the domain and the stack's name from the settings", () => {
    assert.equal(appDomain({ STEPHEN_DOMAIN: " Pivot.Example.com " }), "pivot.example.com");
    assert.equal(appDomain({ STEPHEN_DOMAIN: "none" }), undefined);
    assert.equal(appDomain({}), undefined);
    assert.throws(() => appDomain({ STEPHEN_DOMAIN: "https://pivot.example.com" }), /STEPHEN_DOMAIN/);
    assert.equal(stackName({}), "Stephen");
    assert.equal(stackName({ STEPHEN_STACK: "Pivot" }), "Pivot");
    assert.equal(stackName({ STEPHEN_STACK: "Pivot-test" }), "Pivot-test");
    for (const bad of ["Other", "PivotWebsite", "Pivot-", "StephenWebsite", "stephen"]) assert.throws(() => stackName({ STEPHEN_STACK: bad }), /STEPHEN_STACK/);
  });

  it("falls back to the settings' old PIVOT_ names; the new ones win", () => {
    const old = { PIVOT_REGION: "ap-southeast-7", PIVOT_DOMAIN: "pivot.example.com", PIVOT_STACK: "Pivot-prod", PIVOT_DB_SIZE: "nano", PIVOT_PLAN: "free", PIVOT_SIGNUPS: "open" };
    const read = (env: Record<string, string>) => [region(env), appDomain(env), stackName(env), dbSize(env), plan(env), signUps(env)];
    assert.deepEqual(read(old), ["ap-southeast-7", "pivot.example.com", "Pivot-prod", "nano", "free", "open"]);
    const renamed = Object.fromEntries(Object.entries(old).map(([k, v]) => [k.replace("PIVOT_", "STEPHEN_"), v]));
    assert.deepEqual(read(renamed), read(old));
    const newer = { STEPHEN_REGION: "eu-west-1", STEPHEN_DOMAIN: "none", STEPHEN_STACK: "Pivot", STEPHEN_DB_SIZE: "small", STEPHEN_PLAN: "own", STEPHEN_SIGNUPS: "closed" };
    assert.deepEqual(read({ ...old, ...newer }), ["eu-west-1", undefined, "Pivot", "small", "own", "closed"]);
    assert.equal(region({}), "us-east-1");
  });

  it("says Stephen in a new stack, and changes no word in one from before", () => {
    const fresh = synth("Stephen");
    fresh.hasResourceProperties("AWS::Lambda::Function", { FunctionName: "stephen-ops", Description: Match.stringLikeRegexp("^Stephen ") });
    const said = (t: Template) => [...JSON.stringify(t.toJSON()).matchAll(/"(?:Description|Comment)":"([^"]*)"/g)].map((m) => m[1]);
    assert.ok(said(fresh).some((d) => /Stephen/.test(d)));
    for (const d of said(fresh)) assert.doesNotMatch(d, /pivot/i);
    for (const d of said(t)) assert.doesNotMatch(d, /stephen/i);
  });

  it("gives a second copy its own names", () => {
    const copy = synth("Pivot-test");
    copy.hasResourceProperties("AWS::Lambda::Function", { FunctionName: "pivot-test-ops" });
    copy.hasResourceProperties("AWS::Events::EventBus", { Name: "pivot-test" });
  });

  it("runs the Jira importer from its own queue, with a sealing key the API can read", () => {
    t.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1,
      FunctionResponseTypes: ["ReportBatchItemFailures"],
      ScalingConfig: { MaximumConcurrency: 2 },
    });
    t.hasResourceProperties("AWS::SQS::Queue", {
      VisibilityTimeout: 1800,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
    });
    t.hasResourceProperties("AWS::SecretsManager::Secret", {
      GenerateSecretString: { PasswordLength: 64, ExcludePunctuation: true },
    });
    // The API gets the queue URL and secret ARN.
    t.hasResourceProperties("AWS::Lambda::Function", {
      Description: "Pivot API (pivot)",
      Environment: {
        Variables: Match.objectLike({
          IMPORT_QUEUE_URL: Match.anyValue(),
          JIRA_SEAL_SECRET_ARN: Match.anyValue(),
        }),
      },
    });
  });

  it("pushes live updates over a WebSocket, billed per use", () => {
    t.hasResourceProperties("AWS::DynamoDB::Table", {
      BillingMode: "PAY_PER_REQUEST",
      TimeToLiveSpecification: { AttributeName: "expires", Enabled: true },
    });
    t.hasResourceProperties("AWS::ApiGatewayV2::Api", { ProtocolType: "WEBSOCKET" });
    t.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      StageName: "live",
      DefaultRouteSettings: { ThrottlingRateLimit: 100, ThrottlingBurstLimit: 200 },
    });
    // Connecting runs a Lambda; the keep-alives don't.
    t.hasResourceProperties("AWS::ApiGatewayV2::Integration", { IntegrationType: "MOCK" });
    // The Lambda that faces the internet unauthenticated can't reach the database.
    const fns = Object.values(t.findResources("AWS::Lambda::Function")).map((f) => f.Properties.Environment?.Variables ?? {});
    const live = fns.filter((v) => v.LIVE_TABLE);
    assert.equal(live.length, 3);
    assert.equal(live.filter((v) => v.LIVE_URL && v.DB_CLUSTER_ARN).length, 2);
    assert.equal(live.filter((v) => !v.LIVE_URL && !v.DB_CLUSTER_ARN).length, 1);
  });

  it("keeps data, logins, logs and the sealing key when the stack is deleted", () => {
    for (const type of ["AWS::S3::Bucket", "AWS::Cognito::UserPool", "AWS::Logs::LogGroup", "AWS::SecretsManager::Secret"]) {
      const found = Object.entries(t.findResources(type)).filter(([id]) => !id.includes("DbClusterSecret"));
      assert.ok(found.length > 0, type);
      for (const [id, res] of found) assert.equal(res.DeletionPolicy, "Retain", id);
    }
  });

  it("leaves subnet AZs to CloudFormation (no hardcoded AZ names)", () => {
    const subnets = Object.values(t.findResources("AWS::EC2::Subnet"));
    assert.equal(subnets.length, 2);
    subnets.forEach((s, i) => {
      assert.deepEqual(s.Properties.AvailabilityZone, { "Fn::Select": [i, { "Fn::GetAZs": "" }] });
    });
  });
});
