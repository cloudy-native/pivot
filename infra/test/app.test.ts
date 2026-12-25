import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

/** Run `app.sh deploy` with a stub `aws` and `bun`; returns the last cdk command and the database names it was given. */
function deploy(stack: string, cluster = "echo first first_admin"): string {
  const dir = mkdtempSync(path.join(tmpdir(), "app-"));
  cpSync(path.join(__dirname, "..", "scripts"), path.join(dir, "scripts"), { recursive: true });
  mkdirSync(path.join(dir, "bin"));
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(dir, "bin", name), 0o755);
  };
  stub("aws", `case "$*" in *describe-db-clusters*) ${cluster} ;; *HostedZoneId*) echo None ;; *) ${stack} ;; esac`);
  stub("bun", "exit 0");
  stub("bunx", `echo "$* \${PIVOT_DB_NAME-new} \${PIVOT_DB_ADMIN-new}" >"${dir}/ran"`);
  const env = { PATH: `${dir}/bin:${process.env.PATH}`, STEPHEN_STACK: "Pivot", PIVOT_DB_NAME: "stray" };
  execFileSync("bash", ["scripts/app.sh", "deploy"], { cwd: dir, env, stdio: "pipe" });
  return readFileSync(path.join(dir, "ran"), "utf8").trim();
}

describe("app.sh", () => {
  it("builds a live stack with the names its database has", () => {
    assert.equal(
      deploy("printf 'UPDATE_COMPLETE\\tarn:cluster\\n'"),
      "cdk deploy Pivot --parameters Pivot:DatabaseName=first first first_admin",
    );
  });

  it("gives a new stack the default names", () => {
    const fresh = "cdk deploy Pivot --parameters Pivot:DatabaseName=pivot new new";
    assert.equal(deploy("echo 'Stack with id Pivot does not exist' >&2; exit 254"), fresh);
    assert.equal(deploy("printf 'ROLLBACK_COMPLETE\\tNone\\n'"), fresh);
  });

  /** What `app.sh diff` works on, without the setting, in an account that has these stacks. */
  function found(stacks: string[], otherwise = "does not exist"): string {
    const dir = mkdtempSync(path.join(tmpdir(), "stack-"));
    cpSync(path.join(__dirname, "..", "scripts"), path.join(dir, "scripts"), { recursive: true });
    mkdirSync(path.join(dir, "bin"));
    const stub = (name: string, body: string) => {
      writeFileSync(path.join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(path.join(dir, "bin", name), 0o755);
    };
    const has = stacks.map((s) => `*"--stack-name ${s} "*OutputKey*) printf 'CREATE_COMPLETE\\tarn:c\\n' ;; *"--stack-name ${s} "*) echo CREATE_COMPLETE ;;`).join(" ");
    stub("aws", `case "$*" in *describe-db-clusters*) echo first first_admin ;; ${has} *) echo "${otherwise}" >&2; exit 254 ;; esac`);
    stub("bunx", 'echo "$* $STEPHEN_STACK"');
    const env = { PATH: `${dir}/bin:${process.env.PATH}` };
    return execFileSync("bash", ["scripts/app.sh", "diff"], { cwd: dir, env, stdio: "pipe", encoding: "utf8" }).trim();
  }

  it("works on the stack the account has, and starts Stephen where there is none", () => {
    assert.equal(found([]), "cdk diff Stephen Stephen");
    assert.equal(found(["Stephen"]), "cdk diff Stephen Stephen");
    assert.equal(found(["Pivot"]), "cdk diff Pivot Pivot");
    assert.equal(found(["Pivot", "Pivot-dev"]), "cdk diff Pivot Pivot");
    assert.throws(() => found(["Pivot", "Stephen"]), /two stacks/);
    assert.throws(() => found(["Pivot-prod"]), /STEPHEN_STACK=Pivot-prod/);
    // An expired sign-in is not an empty account.
    assert.throws(() => found([], "Token has expired"), /Token has expired/);
  });

  it("stops when it can't tell, rather than replace the database", () => {
    assert.throws(() => deploy("echo 'Token has expired' >&2; exit 255"), /Token has expired/);
    assert.throws(() => deploy("printf 'UPDATE_COMPLETE\\tNone\\n'"), /names no database/);
    assert.throws(() => deploy("printf 'UPDATE_COMPLETE\\tarn:cluster\\n'", "exit 255"));
    assert.throws(() => deploy("printf 'UPDATE_COMPLETE\\tarn:cluster\\n'", "echo None None"), /Couldn't read/);
  });
});
