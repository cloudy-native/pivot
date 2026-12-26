import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

/** What a live stack answers, besides its status and database. */
interface Live {
  url?: string;
  plan?: string;
  account?: string;
  /** The account's Lambda limit. */
  limit?: string;
  /** What `git describe` and `git status` print; no tag: not a release. */
  tag?: string;
  changes?: string;
  /** Typed at the question, if there is one. */
  typed?: string;
}

/** Run `app.sh deploy` with a stub `aws`, `git` and `bun`; returns the last cdk command and the database names it was given. */
function deploy(
  stack: string,
  cluster = "echo first first_admin",
  setting: Record<string, string> = { STEPHEN_STACK: "Pivot" },
  live: Live = {},
): string {
  const dir = mkdtempSync(path.join(tmpdir(), "app-"));
  cpSync(path.join(__dirname, "..", "scripts"), path.join(dir, "scripts"), { recursive: true });
  mkdirSync(path.join(dir, "bin"));
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(dir, "bin", name), 0o755);
  };
  stub("aws", `case "$*" in *describe-db-clusters*) ${cluster} ;; *WebUrl*) echo ${live.url ?? "https://d1.cloudfront.net"} ;; *PIVOT_PLAN*) echo ${live.plan ?? "own"} ;; *get-caller-identity*) echo ${live.account ?? "111122223333"} ;; *get-account-settings*) echo ${live.limit ?? "1000"} ;; *list-hosted-zones*) echo /hostedzone/Z1 ;; *CertificateArn*) echo arn:cert ;; *) ${stack} ;; esac`);
  stub("bun", "exit 0");
  stub("git", `case "$1" in status) printf %s "${live.changes ?? ""}" ;; *) ${live.tag ? `echo ${live.tag}` : "exit 128"} ;; esac`);
  stub("bunx", `echo "$* \${PIVOT_DB_NAME-new} \${PIVOT_DB_ADMIN-new}\${PIVOT_API_RESERVE+ reserve=\$PIVOT_API_RESERVE}" >"${dir}/ran"`);
  const env = { PATH: `${dir}/bin:${process.env.PATH}`, PIVOT_DB_NAME: "stray", PIVOT_API_RESERVE: "stray", ...setting };
  execFileSync("bash", ["scripts/app.sh", "deploy"], { cwd: dir, env, stdio: "pipe", input: live.typed ?? "" });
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

  const up = "printf 'UPDATE_COMPLETE\\tarn:cluster\\n'";
  const none = "echo 'does not exist' >&2; exit 254";
  /** Deploy over a live stack, or make a new one. */
  const over = (setting: Record<string, string>, live: Live = {}, stack = up) =>
    deploy(stack, undefined, { STEPHEN_STACK: "Pivot", ...setting }, live);

  it("stops in another AWS account than STEPHEN_ACCOUNT", () => {
    assert.match(over({ STEPHEN_ACCOUNT: "111122223333" }), /^cdk deploy Pivot /);
    assert.throws(() => over({ STEPHEN_ACCOUNT: "444455556666", AWS_PROFILE: "stray" }), /account 111122223333, but STEPHEN_ACCOUNT is 444455556666.*now stray/);
  });

  it("asks before it changes the live address", () => {
    const url = "https://stephen.example.com";
    const other = { STEPHEN_DOMAIN: "app.example.com" };
    assert.match(over({ STEPHEN_DOMAIN: "Stephen.example.com" }, { url }), /^cdk deploy Pivot /);
    assert.throws(() => over({}, { url }), /STEPHEN_DOMAIN is not set/);
    assert.throws(() => over(other, { url }), /from stephen\.example\.com to app\.example\.com[^]*Nothing was deployed/);
    assert.throws(() => over(other, { url, typed: "yes\n" }), /Nothing was deployed/);
    assert.match(over(other, { url, typed: "Pivot\n" }), /^cdk deploy Pivot /);
    // Already explicit, or nothing to lose.
    assert.match(over({ STEPHEN_DOMAIN: "none" }, { url }), /^cdk deploy Pivot /);
    assert.match(over(other), /^cdk deploy Pivot /);
  });

  it("asks before it changes the live plan", () => {
    const free = { STEPHEN_PLAN: "free" };
    assert.throws(() => over(free, { tag: "v1.5.0" }), /from own to free[^]*older than 35 days[^]*Nothing was deployed/);
    assert.match(over(free, { tag: "v1.5.0", typed: "Pivot\n" }), /^cdk deploy Pivot /);
    assert.match(over(free, { tag: "v1.5.0", plan: "free" }), /^cdk deploy Pivot /);
    assert.throws(() => over({}, { plan: "free" }), /from free to own/);
    assert.match(over({}, { plan: "None" }), /^cdk deploy Pivot /);
  });

  it("opens sign-ups only on the free plan", () => {
    assert.throws(() => over({ STEPHEN_SIGNUPS: "open" }), /needs STEPHEN_PLAN=free/);
    assert.match(over({ STEPHEN_SIGNUPS: "Open", STEPHEN_PLAN: "Free" }, { tag: "v1.5.0" }, none), /^cdk deploy Pivot /);
  });

  it("puts the free plan only where CloudFront's firewall can be", () => {
    assert.throws(() => over({ STEPHEN_PLAN: "free", STEPHEN_REGION: "eu-west-1" }, { tag: "v1.5.0" }, none), /needs STEPHEN_REGION=us-east-1/);
  });

  it("puts only a clean release on the free plan, but any code on a test stack", () => {
    const free = { STEPHEN_PLAN: "free" };
    assert.throws(() => over(free, {}, none), /deploys only a release/);
    assert.throws(() => over(free, { tag: "v1.5.0", changes: " M web/src/App.tsx" }, none), /deploys only a release/);
    assert.match(over({ ...free, STEPHEN_STACK: "Stephen-test" }, {}, none), /^cdk deploy Stephen-test /);
  });

  it("reserves no Lambdas on the free plan while the account's limit is too low, and won't open sign-ups there", () => {
    const free = (limit: string, signUps = "closed") =>
      over({ STEPHEN_PLAN: "free", STEPHEN_SIGNUPS: signUps }, { tag: "v1.5.0", plan: "free", limit });
    assert.match(free("10"), / reserve=none$/);
    assert.doesNotMatch(free("120"), /reserve/);
    assert.throws(() => free("10", "open"), /only 10 Lambdas at once, and opening sign-ups needs 120/);
    assert.doesNotMatch(free("1000", "open"), /reserve/);
    assert.throws(() => free("None"), /Couldn't read/);
    assert.doesNotMatch(over({}, { limit: "10" }), /reserve/);
  });
});
