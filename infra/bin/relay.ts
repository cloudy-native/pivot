#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { existsSync } from "node:fs";
import path from "node:path";
import { STAGES } from "../lib/config";
import { RelayStack } from "../lib/relay-stack";

const app = new App();
const root = path.join(__dirname, "..", "..");
const lambdaDir = (name: string) => path.join(root, "services", "target", "lambda", name);

for (const name of ["api", "worker"]) {
  if (!existsSync(path.join(lambdaDir(name), "bootstrap"))) {
    throw new Error(`Missing ${lambdaDir(name)}/bootstrap. Run: npm run build:lambdas`);
  }
}

// Until the frontend story lands, ship a placeholder page.
const webDist = path.join(root, "web", "dist");
const siteDir = existsSync(path.join(webDist, "index.html"))
  ? webDist
  : path.join(__dirname, "..", "assets", "placeholder");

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
    siteDir,
    terminationProtection: cfg.stage === "prod",
    description: `Relay ${cfg.stage}: SPA, HTTP API, Rust Lambdas, EventBridge, SQS`,
  });
}
