import { afterAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Every test starts Node, and the first start on a busy CI runner has taken over 5 seconds, the default.
setDefaultTimeout(30_000);

/** What the fake Stephen was sent, and what it answers next. */
let sent: { session: string | null; auth: string | null; method: string; params: Record<string, unknown> }[] = [];
let answers: (Response | object)[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname !== "/mcp") return new Response("<html>", { status: 200 });
    const m = await req.json();
    sent.push({ session: req.headers.get("mcp-session-id"), auth: req.headers.get("authorization"), method: m.method, params: m.params });
    const a = answers.shift() ?? {};
    return a instanceof Response ? a : Response.json({ jsonrpc: "2.0", id: 1, result: a }, { headers: { "mcp-session-id": "s-1" } });
  },
});
afterAll(() => server.stop(true));
beforeEach(() => void ((sent = []), (answers = [])));

const ok = (v: object) => ({ structuredContent: v });
const refused = (text: string) => ({ isError: true, content: [{ type: "text", text }] });

async function stephen(args: string[], env: Record<string, string | undefined> = {}, file = join(import.meta.dir, "stephen.mjs")) {
  const p = Bun.spawn(["node", file, ...args], {
    env: { PATH: process.env.PATH!, STEPHEN_URL: `http://localhost:${server.port}`, STEPHEN_TOKEN: "pvt_x", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

test("next lists ready tasks", async () => {
  answers = [ok({ items: [{ key: "TIDE-1", summary: "Fix it", project: "Tidepool", priority: "high" }], blocked: 2 })];
  const r = await stephen(["next", "TIDE", "--limit", "5"]);
  expect(r).toEqual({ out: "TIDE-1  Fix it  (Tidepool, high)\n", err: "2 more wait on other tasks.\n", code: 0 });
  expect(sent[0]).toEqual({ session: null, auth: "Bearer pvt_x", method: "tools/call", params: { name: "whats_next", arguments: { project: "TIDE", limit: 5 } } });
});

test("a session claims what it starts", async () => {
  expect((await stephen(["session"])).out).toBe("s-1\n");
  answers = [ok({ key: "TIDE-1", summary: "Fix it", claimed: true })];
  const r = await stephen(["start", "TIDE-1"], { STEPHEN_SESSION: "s-1" });
  expect(r).toEqual({ out: "Started TIDE-1  Fix it\n", err: "", code: 0 });
  expect(sent[1].session).toBe("s-1");
  answers = [ok({ key: "TIDE-1", summary: "Fix it", claimed: false })];
  expect((await stephen(["start", "TIDE-1"])).err).toContain("STEPHEN_SESSION");
});

test("done with evidence for every check closes; with some missing it fails and says which", async () => {
  answers = [ok({ key: "A-1", summary: "x", status: "done" })];
  expect((await stephen(["done", "A-1", "--evidence", "1=run 4312", "--evidence=2=a=b"])).code).toBe(0);
  expect(sent[0].params).toEqual({ name: "verify", arguments: { task: "A-1", close: true, evidence: [{ check: "1", evidence: "run 4312" }, { check: "2", evidence: "a=b" }] } });
  answers = [ok({ key: "A-1", summary: "x", status: "verify", doneWhen: [{ text: "one", evidence: "y" }, { text: "two", evidence: null }] })];
  const r = await stephen(["done", "A-1", "--evidence", "1=y"]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("2. two");
});

test("failures say what to fix, and exit 1", async () => {
  answers = [new Response("", { status: 401 }), refused("not found"), refused("this access token is read-only")];
  const said = [];
  for (const args of [["get", "A-1"], ["get", "A-9"], ["log", "A-1", "did it"]]) {
    const r = await stephen(args);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    said.push(r.err);
  }
  expect(said[0]).toContain("STEPHEN_TOKEN");
  expect(said[1]).toContain("No such task: A-9");
  expect(said[2]).toContain("Read and write");
  expect(await stephen(["next"], { STEPHEN_URL: "http://localhost:1" })).toMatchObject({ code: 1, err: expect.stringContaining("Can't reach") });
});

test("wrong usage and settings exit 2 and send nothing", async () => {
  for (const [args, env, says] of [
    [["frobnicate"], {}, "Unknown command"],
    [["toString"], {}, "Unknown command"],
    [["get"], {}, "needs a task"],
    [["log", "A-1"], {}, "Say what you did"],
    [["log", "A-1", "two", "words"], {}, "quotes"],
    [["done", "A-1", "--evidence", "tests pass"], {}, "check's number"],
    [["next", "--all"], {}, "no option --all"],
    [["next"], { STEPHEN_TOKEN: "" }, "Set STEPHEN_TOKEN"],
    [["next"], { STEPHEN_URL: "http://stephen.example.com" }, "https://"],
  ] as const) {
    const r = await stephen([...args], env);
    expect(r.err).toContain(says);
    expect(r.code).toBe(2);
  }
  expect(sent).toEqual([]);
});

test("waits for a database that is waking up", async () => {
  answers = [new Response("", { status: 503 }), ok({ logged: "1" })];
  expect(await stephen(["log", "A-1", "did it"])).toMatchObject({ code: 0, out: "Logged on A-1\n" });
}, 10_000);

test("text from the server can't drive the terminal", async () => {
  answers = [ok({ key: "A-1", summary: "x\u001b[2Jy", status: "ready", type: "task", priority: "low" })];
  expect((await stephen(["get", "A-1"])).out).not.toContain("\u001b");
});

test("runs as a file called just stephen", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "stephen-")), "stephen");
  copyFileSync(join(import.meta.dir, "stephen.mjs"), file);
  expect(await stephen(["help"], {}, file)).toMatchObject({ code: 0, err: "" });
});

test("settings under their old names still work", async () => {
  answers = [ok({ items: [], blocked: 0 })];
  const old = { STEPHEN_URL: undefined, STEPHEN_TOKEN: undefined, PIVOT_URL: `http://localhost:${server.port}`, PIVOT_TOKEN: "pvt_old", PIVOT_SESSION: "s-9" };
  expect((await stephen(["next"], old)).code).toBe(0);
  expect(sent[0]).toMatchObject({ auth: "Bearer pvt_old", session: "s-9" });
});
