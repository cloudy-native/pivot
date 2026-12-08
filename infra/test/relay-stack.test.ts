import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { STAGES, Stage } from "../lib/config";
import { RelayStack } from "../lib/relay-stack";

function fakeDir(file: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "relay-"));
  writeFileSync(path.join(dir, file), "x");
  return dir;
}

function synth(stage: Stage): Template {
  const app = new App();
  const stack = new RelayStack(app, `Relay-${stage}`, {
    env: { account: "111111111111", region: "us-east-1" },
    cfg: STAGES[stage],
    apiCodeDir: fakeDir("bootstrap"),
    workerCodeDir: fakeDir("bootstrap"),
    siteDir: fakeDir("index.html"),
  });
  return Template.fromStack(stack);
}

describe("RelayStack", () => {
  const dev = synth("dev");
  const prod = synth("prod");

  it("runs app Lambdas as Rust on arm64", () => {
    dev.resourcePropertiesCountIs(
      "AWS::Lambda::Function",
      { Runtime: "provided.al2023", Architectures: ["arm64"], Handler: "bootstrap" },
      2,
    );
  });

  it("has nothing that bills while idle", () => {
    for (const t of [dev, prod]) {
      for (const type of [
        "AWS::EC2::NatGateway",
        "AWS::EC2::VPC",
        "AWS::KMS::Key",
        "AWS::RDS::DBCluster",
        "AWS::ElastiCache::CacheCluster",
      ]) {
        t.resourceCountIs(type, 0);
      }
      // No provisioned concurrency anywhere.
      assert.equal(Object.keys(t.findResources("AWS::Lambda::Alias")).length, 0);
    }
  });

  it("fronts the API with one throttled HTTP API $default route", () => {
    dev.resourceCountIs("AWS::ApiGatewayV2::Api", 1);
    dev.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "$default" });
    prod.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      DefaultRouteSettings: { ThrottlingRateLimit: 100, ThrottlingBurstLimit: 200 },
    });
  });

  it("routes relay.* events to the work queue with a DLQ", () => {
    dev.hasResourceProperties("AWS::Events::EventBus", { Name: "relay-dev" });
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
        CacheBehaviors: [Match.objectLike({ PathPattern: "/api/*" })],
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

  it("retains data in prod only", () => {
    prod.hasResource("AWS::S3::Bucket", { DeletionPolicy: "Retain" });
    dev.hasResource("AWS::S3::Bucket", { DeletionPolicy: "Delete" });
  });
});
