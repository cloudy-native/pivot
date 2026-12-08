#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { existsSync } from "node:fs";
import path from "node:path";
import { STAGES } from "../lib/config";
import { RelayStack } from "../lib/relay-stack";
import { SiteStack } from "../lib/site-stack";

const app = new App();
const root = path.join(__dirname, "..", "..");
const lambdaDir = (name: string) => path.join(root, "services", "target", "lambda", name);

for (const name of ["api", "worker", "ops", "importer"]) {
  if (!existsSync(path.join(lambdaDir(name), "bootstrap"))) {
    throw new Error(`Missing ${lambdaDir(name)}/bootstrap. Run: bun run build:lambdas`);
  }
}

const siteDir = path.join(root, "web", "dist");
if (!existsSync(path.join(siteDir, "index.html"))) {
  throw new Error(`Missing ${siteDir}/index.html. Run: bun run build:web`);
}

// Account comes from the CLI profile; region defaults to us-east-1.
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.RELAY_REGION ?? "us-east-1",
};

for (const cfg of Object.values(STAGES)) {
  new RelayStack(app, `Relay-${cfg.stage}`, {
    env,
    cfg,
    apiCodeDir: lambdaDir("api"),
    workerCodeDir: lambdaDir("worker"),
    opsCodeDir: lambdaDir("ops"),
    importerCodeDir: lambdaDir("importer"),
    siteDir,
    terminationProtection: cfg.stage === "prod",
    description: `Relay ${cfg.stage}: SPA, HTTP API, Rust Lambdas, Aurora Serverless v2, EventBridge, SQS`,
  });
}

// Marketing website: its own stack per stage, so the app ships without it and vice versa.
// Skipped (with a note) when website/dist is missing, so app-only synths need no site build.
const websiteDir = path.join(root, "website", "dist");
if (existsSync(path.join(websiteDir, "index.html"))) {
  for (const cfg of Object.values(STAGES)) {
    new SiteStack(app, `RelaySite-${cfg.stage}`, {
      env,
      cfg,
      siteDir: websiteDir,
      terminationProtection: cfg.stage === "prod",
      description: `Relay website ${cfg.stage}: static Astro site on S3 + CloudFront`,
    });
  }
} else {
  console.error(`Note: ${websiteDir} not built; RelaySite-* stacks skipped. Run: bun run build:website`);
}
