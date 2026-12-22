#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { existsSync } from "node:fs";
import path from "node:path";
import { SITE_URL } from "../../website/src/site";
import { SiteStack } from "../lib/site-stack";

// The public website is its own CDK app: it ships without building the Lambdas
// or the web app, and they ship without it. Deploy with scripts/website.sh.
const siteDir = path.join(__dirname, "..", "..", "website", "dist");
if (!existsSync(path.join(siteDir, "index.html"))) {
  throw new Error(`Missing ${siteDir}/index.html. Run: bun run build:website`);
}

new SiteStack(new App(), "PivotWebsite", {
  // CloudFront only takes certificates from us-east-1, so the whole stack lives there.
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "us-east-1" },
  siteDir,
  domainName: new URL(SITE_URL).hostname,
  terminationProtection: true,
  description: "Pivot public website: static files on S3 + CloudFront",
});
