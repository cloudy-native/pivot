import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const scripts = path.join(__dirname, "..", "scripts");

/** Source env.sh beside a .env file, then print the region and the domain; `also` runs after it. */
function load(file: string, env: Record<string, string> = {}, also = ""): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "env-"));
  mkdirSync(path.join(dir, "scripts"));
  copyFileSync(path.join(scripts, "env.sh"), path.join(dir, "scripts", "env.sh"));
  writeFileSync(path.join(dir, ".env"), file);
  const print = 'set -euo pipefail; source scripts/env.sh; printf "%s\\n" "${STEPHEN_REGION-unset}" "${STEPHEN_DOMAIN-unset}";' + also;
  return execFileSync("bash", ["-c", print], { cwd: dir, stdio: "pipe", env: { PATH: process.env.PATH!, ...env }, encoding: "utf8" })
    .trimEnd()
    .split("\n");
}

describe("infra/.env", () => {
  it("reaches the shell scripts", () => {
    assert.deepEqual(load("# note\nPIVOT_REGION=ap-southeast-7 # near me\r\nPIVOT_DOMAIN=\"pivot.example.com\""), [
      "ap-southeast-7",
      "pivot.example.com",
    ]);
    assert.deepEqual(load("# STEPHEN_DOMAIN=pivot.example.com\n"), ["unset", "unset"]);
  });

  it("gives way to the environment, as deploy:test needs", () => {
    assert.deepEqual(load("STEPHEN_REGION=us-east-1\nPIVOT_DOMAIN=pivot.example.com\n", { STEPHEN_DOMAIN: "none" }), ["us-east-1", "none"]);
  });

  it("stops at a region under another name, which would deploy to the default region", () => {
    assert.throws(() => load("OLD_REGION=ap-southeast-7\n"), /OLD_REGION is not a setting/);
    assert.deepEqual(load("AWS_REGION=eu-west-1\nPIVOT_REGION=us-east-1\n"), ["us-east-1", "unset"]);
  });

  it("stops at a misspelled setting, which would otherwise be ignored", () => {
    assert.throws(() => load("STEPHN_DB_SIZE=nano\n"), /STEPHN_DB_SIZE is not a setting/);
    assert.throws(() => load("STEPHEN_DBSIZE=nano\n"), /STEPHEN_DBSIZE is not a setting/);
    assert.throws(() => load("PIVOT_SIGNUP=open\n"), /PIVOT_SIGNUP is not a setting/);
    assert.deepEqual(load("STEPHEN_DB_SIZE=nano\nPIVOT_PLAN=free\nPIVOT_SIGNUPS=open\nPIVOT_STACK=Pivot-hosted\nEDITOR=vi\n"), ["unset", "unset"]);
  });

  it("still takes the old PIVOT_ names, and says so", () => {
    assert.deepEqual(load("PIVOT_REGION=ap-southeast-7 # near me\nPIVOT_DOMAIN='pivot.example.com'\n"), ["ap-southeast-7", "pivot.example.com"]);
    const note = (file: string) => load(file, {}, 'echo "old: $old_names"').at(-1);
    assert.equal(note("PIVOT_STACK=Pivot\nPIVOT_REGION=us-east-1\n"), "old: PIVOT_REGION PIVOT_STACK");
    assert.equal(note("STEPHEN_REGION=us-east-1\n"), "old:");
  });

  it("lets the new name win in one place, and the environment win over the file under either name", () => {
    assert.equal(load("PIVOT_REGION=us-east-1\nSTEPHEN_REGION=eu-west-1\n")[0], "eu-west-1");
    assert.equal(load("STEPHEN_REGION=eu-west-1\nPIVOT_REGION=us-east-1\n")[0], "eu-west-1");
    assert.equal(load("", { PIVOT_DOMAIN: "a.example.com", STEPHEN_DOMAIN: "none" })[1], "none");
    assert.equal(load("PIVOT_DOMAIN=a.example.com\n", { STEPHEN_DOMAIN: "none" })[1], "none");
    assert.equal(load("STEPHEN_DOMAIN=a.example.com\n", { PIVOT_DOMAIN: "none" })[1], "none");
  });

  it("lets every script insist on one AWS account", () => {
    assert.deepEqual(load("STEPHEN_ACCOUNT=111122223333\n"), ["unset", "unset"]);
    for (const f of ["app.sh", "bootstrap.sh", "ops.sh", "website.sh"]) {
      assert.match(readFileSync(path.join(scripts, f), "utf8"), /^check_account$/m, f);
    }
  });

  it("is loaded by every script that reads settings", () => {
    for (const f of ["app.sh", "bootstrap.sh", "ops.sh", "website.sh"]) {
      assert.match(readFileSync(path.join(scripts, f), "utf8"), /^source .*env\.sh"$/m, f);
    }
  });
});
