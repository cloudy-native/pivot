import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const scripts = path.join(__dirname, "..", "scripts");

/** Source env.sh beside a .env file, then print the variables. */
function load(file: string, env: Record<string, string> = {}): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "env-"));
  mkdirSync(path.join(dir, "scripts"));
  copyFileSync(path.join(scripts, "env.sh"), path.join(dir, "scripts", "env.sh"));
  writeFileSync(path.join(dir, ".env"), file);
  const print = 'set -euo pipefail; source scripts/env.sh; printf "%s\\n" "${PIVOT_REGION-unset}" "${PIVOT_DOMAIN-unset}"';
  return execFileSync("bash", ["-c", print], { cwd: dir, env: { PATH: process.env.PATH!, ...env }, encoding: "utf8" })
    .trimEnd()
    .split("\n");
}

describe("infra/.env", () => {
  it("reaches the shell scripts", () => {
    assert.deepEqual(load("# note\nPIVOT_REGION=ap-southeast-7 # near me\r\nPIVOT_DOMAIN=\"pivot.example.com\""), [
      "ap-southeast-7",
      "pivot.example.com",
    ]);
    assert.deepEqual(load("# PIVOT_DOMAIN=pivot.example.com\n"), ["unset", "unset"]);
  });

  it("gives way to the environment, as deploy:test needs", () => {
    assert.deepEqual(load("PIVOT_REGION=us-east-1\nPIVOT_DOMAIN=pivot.example.com\n", { PIVOT_DOMAIN: "none" }), ["us-east-1", "none"]);
  });

  it("stops at a region under another name, which would deploy to the default region", () => {
    assert.throws(() => load("OLD_REGION=ap-southeast-7\n"), /OLD_REGION is not a setting/);
    assert.deepEqual(load("AWS_REGION=eu-west-1\nPIVOT_REGION=us-east-1\n"), ["us-east-1", "unset"]);
  });

  it("stops at a misspelled setting, which would otherwise be ignored", () => {
    assert.throws(() => load("PIIVOT_DB_SIZE=nano\n"), /PIIVOT_DB_SIZE is not a setting/);
    assert.throws(() => load("PIVOT_DBSIZE=nano\n"), /PIVOT_DBSIZE is not a setting/);
    assert.throws(() => load("PIVOT_SIGNUP=open\n"), /PIVOT_SIGNUP is not a setting/);
    assert.deepEqual(load("PIVOT_DB_SIZE=nano\nPIVOT_PLAN=free\nPIVOT_SIGNUPS=open\nPIVOT_STACK=Pivot-hosted\nEDITOR=vi\n"), ["unset", "unset"]);
  });

  it("is loaded by every script that reads settings", () => {
    for (const f of ["app.sh", "bootstrap.sh", "ops.sh", "website.sh"]) {
      assert.match(readFileSync(path.join(scripts, f), "utf8"), /^source .*env\.sh"$/m, f);
    }
  });
});
