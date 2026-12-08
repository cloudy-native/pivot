import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { STAGES, Stage } from "../lib/config";
import { SiteStack } from "../lib/site-stack";

function fakeSite(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "site-"));
  writeFileSync(path.join(dir, "index.html"), "x");
  writeFileSync(path.join(dir, "404.html"), "x");
  mkdirSync(path.join(dir, "_astro"));
  writeFileSync(path.join(dir, "_astro", "font.abc123.woff2"), "x");
  return dir;
}

function synth(stage: Stage): Template {
  const stack = new SiteStack(new App(), `RelaySite-${stage}`, {
    env: { account: "111111111111", region: "us-east-1" },
    cfg: STAGES[stage],
    siteDir: fakeSite(),
  });
  return Template.fromStack(stack);
}

describe("SiteStack", () => {
  const dev = synth("dev");
  const prod = synth("prod");

  it("serves a private bucket through CloudFront with OAC", () => {
    dev.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
    dev.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true, RestrictPublicBuckets: true }),
    });
  });

  it("caches hashed assets for a year, immutable; pages revalidate", () => {
    dev.hasResourceProperties("Custom::CDKBucketDeployment", {
      DestinationBucketKeyPrefix: "_astro/",
      Prune: false,
      SystemMetadata: { "cache-control": "public, max-age=31536000, immutable" },
    });
    dev.hasResourceProperties("Custom::CDKBucketDeployment", {
      Exclude: ["_astro/*"],
      DistributionPaths: ["/*"],
      SystemMetadata: { "cache-control": "public, max-age=0, s-maxage=31536000, must-revalidate" },
    });
  });

  it("answers missing pages with 404.html, compresses, and sends a strict CSP", () => {
    dev.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({ Compress: true }),
        CustomErrorResponses: Match.arrayWith([
          Match.objectLike({ ErrorCode: 403, ResponseCode: 404, ResponsePagePath: "/404.html" }),
        ]),
      }),
    });
    dev.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp("script-src 'inline-speculation-rules'"),
          }),
        }),
      }),
    });
  });

  it("names account-global CloudFront resources per stage and region", () => {
    dev.hasResourceProperties("AWS::CloudFront::OriginAccessControl", {
      OriginAccessControlConfig: Match.objectLike({ Name: "relay-website-dev-us-east-1" }),
    });
    dev.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
      ResponseHeadersPolicyConfig: Match.objectLike({ Name: "relay-website-dev-us-east-1-headers" }),
    });
  });

  it("keeps the prod bucket on stack deletion", () => {
    prod.hasResource("AWS::S3::Bucket", { DeletionPolicy: "Retain" });
    dev.hasResource("AWS::S3::Bucket", { DeletionPolicy: "Delete" });
  });
});
