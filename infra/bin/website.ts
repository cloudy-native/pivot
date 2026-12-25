#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { existsSync } from "node:fs";
import path from "node:path";
import { OLD_SITE_HOST, SITE_URL } from "../../site";
import { SiteStack } from "../lib/site-stack";

// The public website is its own CDK app: it ships without building the Lambdas
// or the web app, and they ship without it. Deploy with scripts/website.sh.
const siteDir = path.join(__dirname, "..", "..", "website", "dist");
if (!existsSync(path.join(siteDir, "index.html"))) {
  throw new Error(`Missing ${siteDir}/index.html. Run: bun run build:website`);
}

// The stack keeps its first name: another name would be a second site beside this one.
new SiteStack(new App(), "PivotWebsite", {
  // CloudFront only takes certificates from us-east-1, so the whole stack lives there.
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "us-east-1" },
  siteDir,
  domainName: new URL(SITE_URL).hostname,
  oldDomainName: OLD_SITE_HOST,
  // github.com/cloudy-native/stephen.cloud, environment "website", as GitHub names it to AWS. The numbers never change
  // or get reused, unlike the names. After renaming the repository, change the name here and deploy.
  deploySubject: "repo:cloudy-native@352946/stephen.cloud@1487891120:environment:website",
  terminationProtection: true,
  description: "Stephen public website: static files on S3 + CloudFront",
});
