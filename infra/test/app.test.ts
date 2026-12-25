import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

/** Run `app.sh deploy` with a stub `aws` and `bun`; returns the last cdk command and the database names it was given. */
function deploy(stack: string, cluster = "echo first first_admin", setting: Record<string, string> = { STEPHEN_STACK: "Pivot" }): string {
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
  const env = { PATH: `${dir}/bin:${process.env.PATH}`, PIVOT_DB_NAME: "stray", ...setting };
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

  it("makes Stephen without a setting, but never beside a stack from before that name", () => {
    /** Deploy without STEPHEN_STACK, in an account that has these stacks. */
    const unset = (stacks: string[], otherwise = "does not exist") => {
      const has = stacks.map((s) => `*"--stack-name ${s} "*) printf 'UPDATE_COMPLETE\\tarn:cluster\\n' ;;`).join(" ");
      return deploy(`case "$* " in ${has} *) echo "${otherwise}" >&2; exit 254 ;; esac`, undefined, {});
    };
    assert.match(unset([]), /^cdk deploy Stephen /);
    assert.match(unset(["Stephen"]), /^cdk deploy Stephen .*DatabaseName=first/);
    assert.match(unset(["Stephen", "Pivot"]), /^cdk deploy Stephen /);
    assert.throws(() => unset(["Pivot"]), /Set STEPHEN_STACK=Pivot in/);
    assert.throws(() => unset(["Pivot-prod"]), /Set STEPHEN_STACK=Pivot-prod in/);
    assert.throws(() => unset([], "Token has expired"), /Token has expired/);
  });

  it("stops when it can't tell, rather than replace the database", () => {
    assert.throws(() => deploy("echo 'Token has expired' >&2; exit 255"), /Token has expired/);
    assert.throws(() => deploy("printf 'UPDATE_COMPLETE\\tNone\\n'"), /names no database/);
    assert.throws(() => deploy("printf 'UPDATE_COMPLETE\\tarn:cluster\\n'", "exit 255"));
    assert.throws(() => deploy("printf 'UPDATE_COMPLETE\\tarn:cluster\\n'", "echo None None"), /Couldn't read/);
  });
});
