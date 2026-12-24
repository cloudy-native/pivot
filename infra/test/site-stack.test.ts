import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redirectAndIndex, redirectOnly } from "../lib/constructs/static-site";
import { SiteStack } from "../lib/site-stack";

function fakeSite(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "site-"));
  writeFileSync(path.join(dir, "index.html"), "x");
  writeFileSync(path.join(dir, "404.html"), "x");
  mkdirSync(path.join(dir, "_astro"));
  writeFileSync(path.join(dir, "_astro", "font.abc123.woff2"), "x");
  return dir;
}

describe("SiteStack", () => {
  const site = Template.fromStack(
    new SiteStack(new App(), "PivotWebsite", {
      env: { account: "111111111111", region: "us-east-1" },
      siteDir: fakeSite(),
      domainName: "example.org",
      oldDomainName: "old.example.com",
    }),
  );

  it("answers at its own address, with a certificate and records in the given zone", () => {
    const zone = { Ref: "SiteHostedZoneId" };
    const oldZone = { Ref: "HostedZoneId" };
    site.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({ Aliases: ["example.org", "old.example.com"] }),
    });
    site.hasResourceProperties("AWS::CertificateManager::Certificate", {
      DomainName: "example.org",
      SubjectAlternativeNames: ["old.example.com"],
      DomainValidationOptions: [
        { DomainName: "example.org", HostedZoneId: zone },
        { DomainName: "old.example.com", HostedZoneId: oldZone },
      ],
    });
    for (const Type of ["A", "AAAA"]) {
      site.hasResourceProperties("AWS::Route53::RecordSet", { Type, Name: "example.org.", HostedZoneId: zone });
      site.hasResourceProperties("AWS::Route53::RecordSet", { Type, Name: "old.example.com.", HostedZoneId: oldZone });
    }
  });

  it("sends the old address to the same page at the new one", () => {
    const run = (code: string, host: string, uri: string, querystring = {}) =>
      new Function(`${code}; return handler;`)()({ request: { headers: { host: { value: host } }, uri, querystring } });
    const both = redirectAndIndex("old.example.com", "example.org");
    const files = redirectOnly("old.example.com", "example.org");
    const q = { a: { value: "1", multiValue: [{ value: "1" }, { value: "2" }] }, b: { value: "" } };
    assert.equal(run(both, "old.example.com", "/docs/", q).headers.location.value, "https://example.org/docs/?a=1&a=2&b");
    assert.equal(run(files, "old.example.com", "/.well-known/x.json").statusCode, 301);
    assert.equal(run(both, "example.org", "/docs/").uri, "/docs/index.html");
    assert.equal(run(files, "example.org", "/.well-known/x.json").uri, "/.well-known/x.json");
  });

  it("serves a private bucket through CloudFront with OAC", () => {
    site.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
    site.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true, RestrictPublicBuckets: true }),
    });
  });

  it("publishes agent skills with CORS", () => {
    site.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: [Match.objectLike({ PathPattern: "/.well-known/*" })],
      }),
    });
  });

  it("caches hashed assets for a year, immutable; pages revalidate", () => {
    site.hasResourceProperties("Custom::CDKBucketDeployment", {
      DestinationBucketKeyPrefix: "_astro/",
      Prune: false,
      SystemMetadata: { "cache-control": "public, max-age=31536000, immutable" },
    });
    site.hasResourceProperties("Custom::CDKBucketDeployment", {
      Exclude: ["_astro/*"],
      DistributionPaths: ["/*"],
      SystemMetadata: { "cache-control": "public, max-age=0, s-maxage=31536000, must-revalidate" },
    });
  });

  it("answers missing pages with 404.html, compresses, and sends a strict CSP", () => {
    site.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({ Compress: true }),
        CustomErrorResponses: Match.arrayWith([
          Match.objectLike({ ErrorCode: 403, ResponseCode: 404, ResponsePagePath: "/404.html" }),
        ]),
      }),
    });
    site.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp("script-src 'self' 'inline-speculation-rules'"),
          }),
        }),
      }),
    });
  });
});
