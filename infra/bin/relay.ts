#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { existsSync } from "node:fs";
import path from "node:path";
import { CertStack } from "../lib/cert-stack";
import { STAGES, stageDomain } from "../lib/config";
import { RelayStack } from "../lib/relay-stack";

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
  const domainName = stageDomain(cfg.stage);
  if (domainName) {
    new CertStack(app, `Pivot-${cfg.stage}-${env.region}-Cert`, {
      env: { ...env, region: "us-east-1" },
      domainName,
      description: `Pivot ${cfg.stage}: certificate for ${domainName}`,
    });
  }
  new RelayStack(app, `Pivot-${cfg.stage}`, {
    env,
    cfg,
    apiCodeDir: lambdaDir("api"),
    workerCodeDir: lambdaDir("worker"),
    opsCodeDir: lambdaDir("ops"),
    importerCodeDir: lambdaDir("importer"),
    siteDir,
    domainName,
    terminationProtection: cfg.stage === "prod",
    description: `Pivot ${cfg.stage}: SPA, HTTP API, Rust Lambdas, Aurora Serverless v2, EventBridge, SQS`,
  });
}
