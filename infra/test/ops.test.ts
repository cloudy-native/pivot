import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

/** Run `ops.sh invite` with a stub `aws`; `create` is what it does for a new account. */
function invite(email: string, create = "echo '{}'", pool = "echo us-east-1_pool") {
  const dir = mkdtempSync(path.join(tmpdir(), "ops-"));
  cpSync(path.join(__dirname, "..", "scripts"), path.join(dir, "scripts"), { recursive: true });
  mkdirSync(path.join(dir, "bin"));
  const calls = path.join(dir, "calls");
  writeFileSync(
    path.join(dir, "bin", "aws"),
    `#!/usr/bin/env bash\necho "$*" >>"${calls}"\ncase "$*" in *describe-stacks*) ${pool} ;; *RESEND*) exit 0 ;; *) ${create} ;; esac\n`,
  );
  chmodSync(path.join(dir, "bin", "aws"), 0o755);
  const env = { PATH: `${dir}/bin:${process.env.PATH}`, STEPHEN_STACK: "Pivot-test" };
  const r = spawnSync("bash", ["scripts/ops.sh", "invite", email], { cwd: dir, env, encoding: "utf8" });
  return { ...r, calls: existsSync(calls) ? readFileSync(calls, "utf8") : "" };
}

describe("ops.sh invite", () => {
  it("makes an account with a verified address in the stack's pool", () => {
    const r = invite("ada@example.com");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.calls, /--stack-name Pivot-test /);
    assert.match(
      r.calls,
      /admin-create-user .*--user-pool-id us-east-1_pool --username ada@example\.com --user-attributes Name=email,Value=ada@example\.com Name=email_verified,Value=true/,
    );
    assert.match(r.stdout, /Invited ada@example\.com/);
  });

  it("sends the invitation again when the account is there", () => {
    const r = invite("ada@example.com", "echo UsernameExistsException >&2; exit 254");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.calls, /--message-action RESEND/);
  });

  it("fails out loud", () => {
    const refused = invite("ada@example.com", "echo AccessDenied >&2; exit 254");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /AccessDenied/);
    assert.equal(invite("ada@example.com", undefined, "echo None").status, 1);
    const none = invite("ada");
    assert.equal(none.status, 2);
    assert.equal(none.calls, "");
  });
});
