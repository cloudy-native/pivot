#!/usr/bin/env node
// Stephen from a shell: for CI and agents without MCP. Node 20 or later (or Bun), no dependencies.
// Install and use: docs/agent-tools.md, "The command line".
//
// It calls the MCP tools at /mcp, so the rules live on the server. Only globals here, no imports or exports:
// saved as plain "stephen", Node may read this file as either kind of module.

const HELP = `Usage: stephen <command>

  next [PROJECT] [--limit N]      ready tasks, best first
  get TASK                        a task with its checks, links and work log
  start TASK [--take-over]        move it to Doing and claim it
  log TASK [TEXT]                 what you did; also --found TEXT, --next TEXT
  done TASK [--evidence N=TEXT]   move it to Done, with evidence for Done-when check N (repeat per check)
       [--because TEXT]           or say why it is Done without
  session                         open a session and print its id

  --json                          print the server's reply as JSON

Settings, from the environment:
  STEPHEN_URL       your Stephen's address, https://...
  STEPHEN_TOKEN     an access token (Settings > Connect an agent)
  STEPHEN_SESSION   optional, from "stephen session": ties your work together and claims what you start

Exit status: 0 done, 1 refused or failed, 2 wrong usage or settings.`;

/** Each command: how many plain words it takes, and its options (true: takes a value). */
const COMMANDS = {
  next: { words: [0, 1], options: { limit: true } },
  get: { words: [1, 1], options: {} },
  start: { words: [1, 1], options: { "take-over": false } },
  log: { words: [1, 2], options: { found: true, next: true } },
  done: { words: [1, 1], options: { evidence: true, because: true } },
  session: { words: [0, 0], options: {} },
};

class Failure extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}
const usage = (message) => new Failure(`${message}\nSee: stephen help`, 2);

/** Text from the server, without codes that could drive the terminal. */
const clean = (s) => String(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
const say = (s) => console.log(clean(s));
const warn = (s) => console.error(clean(s));

function parse(argv) {
  const [name, ...rest] = argv;
  if (!Object.hasOwn(COMMANDS, name)) throw usage(`Unknown command: ${name}`);
  const { words: [min, max], options } = COMMANDS[name];
  const words = [];
  const opts = { evidence: [] };
  while (rest.length) {
    const a = rest.shift();
    if (a === "--") {
      words.push(...rest.splice(0));
    } else if (!a.startsWith("--")) {
      words.push(a);
    } else {
      const eq = a.indexOf("=");
      const key = a.slice(2, eq < 0 ? undefined : eq);
      if (key === "json" && eq < 0) opts.json = true;
      else if (!Object.hasOwn(options, key)) throw usage(`stephen ${name} has no option ${a}`);
      else if (!options[key]) {
        if (eq >= 0) throw usage(`--${key} takes no value`);
        opts[key] = true;
      } else {
        const value = eq < 0 ? rest.shift() : a.slice(eq + 1);
        if (!value?.trim()) throw usage(`--${key} needs a value`);
        if (key === "evidence") opts.evidence.push(value);
        else opts[key] = value;
      }
    }
  }
  if (words.length < min) throw usage(`stephen ${name} needs a task, such as TIDE-12`);
  if (words.length > max) throw usage(`Too many words for stephen ${name}. Put text in quotes.`);
  return { name, words, opts };
}

function settings(vars) {
  // PIVOT_...: their names before the product was called Stephen.
  const env = Object.fromEntries(["URL", "TOKEN", "SESSION"].map((k) => [`STEPHEN_${k}`, vars[`STEPHEN_${k}`] ?? vars[`PIVOT_${k}`]]));
  if (!env.STEPHEN_URL) throw new Failure("Set STEPHEN_URL to your Stephen's address, such as https://stephen.example.com", 2);
  if (!env.STEPHEN_TOKEN) throw new Failure("Set STEPHEN_TOKEN to an access token. Create one in Stephen: Settings > Connect an agent.", 2);
  let url;
  try {
    url = new URL(env.STEPHEN_URL.trim());
  } catch {
    throw new Failure(`STEPHEN_URL is not an address: ${env.STEPHEN_URL}`, 2);
  }
  // The token goes with every request.
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Failure("STEPHEN_URL must start with https://", 2);
  return { url: new URL("/mcp", url), token: env.STEPHEN_TOKEN.trim(), session: env.STEPHEN_SESSION?.trim() };
}

const WAKING = Symbol("waking");

async function post(to, method, params) {
  let res;
  try {
    res = await fetch(to.url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${to.token}`,
        ...(to.session && { "Mcp-Session-Id": to.session }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  } catch (e) {
    throw new Failure(`Can't reach ${to.url.origin}: ${e.cause?.message ?? e.message}. Check STEPHEN_URL.`);
  }
  if (res.status === 503) return WAKING;
  if (res.status === 401) throw new Failure("Stephen doesn't accept this token: it is wrong, expired or revoked. Create one in Settings > Connect an agent, and set STEPHEN_TOKEN.");
  if (res.status === 429) throw new Failure("Too many requests. Try again in a minute.");
  const reply = await res.json().catch(() => null);
  if (!res.ok || reply?.jsonrpc !== "2.0") throw new Failure(`${to.url.origin} answered ${res.status}, not as a Stephen does. Check STEPHEN_URL.`);
  if (reply.error) throw new Failure(reply.error.message);
  if (reply.result?.isError && /waking up/.test(reply.result.content?.[0]?.text)) return WAKING;
  return { result: reply.result, session: res.headers.get("mcp-session-id") };
}

/** One request. A Stephen that slept needs about 15 seconds, and does nothing until it's awake, so asking again is safe. */
async function ask(to, method, params) {
  for (let i = 0; i < 12; i++) {
    const r = await post(to, method, params);
    if (r !== WAKING) return r;
    if (i === 0) warn("Waking the database...");
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  throw new Failure("The database is still waking up. Try again in a minute.");
}

async function tool(to, name, args) {
  const { result } = await ask(to, "tools/call", { name, arguments: args });
  if (!result.isError) return result.structuredContent;
  const message = result.content?.[0]?.text ?? "refused";
  if (message === "not found") throw new Failure(`No such ${name === "whats_next" ? "project" : "task"}: ${args.task ?? args.project}`);
  if (/read-only/.test(message)) throw new Failure(`This token can only read. stephen ${to.command} needs a "Read and write" token.`);
  throw new Failure(message.replace("call start again with takeOver true", "run it again with --take-over"));
}

const heading = (t) => `${t.key}  ${t.summary}`;

function showTask(t) {
  say(heading(t));
  say([t.status, t.type, `${t.priority} priority`, ...(t.labels ?? [])].join(" · "));
  if (t.url) say(t.url);
  if (t.status === "needs_you") say(`\nNeeds the human${t.needsWhere ? ` (${t.needsWhere})` : ""}: ${t.needsStep ?? ""}`);
  if (t.answered) say(`\nAnswered: ${t.answered.answer}`);
  if (t.description) say(`\n${t.description}`);
  const list = (title, items) => items?.length && say(`\n${title}\n${items.map((x) => `  ${x}`).join("\n")}`);
  list("Done when", t.doneWhen?.map((c, n) => `${n + 1}. [${c.evidence ? "x" : " "}] ${c.text}${c.evidence ? ` (${c.evidence})` : ""}`));
  list("Blocked by", t.blockedBy?.filter((b) => !["done", "dropped"].includes(b.status)).map(heading));
  list("Links", t.refs?.map((r) => [r.kind, r.title, r.url].filter(Boolean).join("  ")));
  list("Work log", t.comments?.map((c) => `${c.createdAt?.slice(0, 10) ?? ""}  ${c.body.replace(/\n/g, "\n    ")}`));
}

/** "2=text" to evidence for check 2. */
function evidence(e) {
  const m = /^(\d+)=(.*\S.*)$/s.exec(e);
  if (!m) throw usage(`--evidence is the check's number and what shows it: --evidence "1=tests pass, run 4312"`);
  return { check: m[1], evidence: m[2].trim() };
}

async function run(argv, env) {
  if (!argv.length || ["help", "--help", "-h"].includes(argv[0]) || argv.includes("--help")) return console.log(HELP);
  const { name, words, opts } = parse(argv);
  const [task, text] = words;
  if (opts.evidence.length && opts.because) throw usage("Give --evidence or --because, not both");
  const proof = opts.evidence.map(evidence);
  if (name === "log" && !text && !opts.found && !opts.next) throw usage("Say what you did, or give --found or --next");
  if (opts.limit !== undefined && !/^([1-9]|[1-4]\d|50)$/.test(opts.limit)) throw usage("--limit is a number from 1 to 50");
  const to = { ...settings(env), command: name };
  const out = (reply, show) => (opts.json ? console.log(JSON.stringify(reply, null, 2)) : show(reply));

  switch (name) {
    case "session": {
      const { session } = await ask({ ...to, session: undefined }, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "stephen-cli", version: "1" },
      });
      if (!session) throw new Failure('This token can only read. A session needs a "Read and write" token.');
      return out({ session }, () => say(session));
    }
    case "next": {
      const reply = await tool(to, "whats_next", { ...(task && { project: task }), ...(opts.limit && { limit: Number(opts.limit) }) });
      return out(reply, ({ items, blocked }) => {
        for (const t of items) say(`${heading(t)}  (${[t.project, t.priority, t.planned && `today: ${t.planned}`].filter(Boolean).join(", ")})`);
        if (!items.length) warn("Nothing is ready.");
        if (blocked) warn(`${blocked} more ${blocked === 1 ? "waits" : "wait"} on other tasks.`);
      });
    }
    case "get":
      return out(await tool(to, "get", { task }), showTask);
    case "start": {
      const reply = await tool(to, "start", { task, ...(opts["take-over"] && { takeOver: true }) });
      return out(reply, (t) => {
        say(`Started ${heading(t)}`);
        if (t.answered) say(`Answered: ${t.answered.answer}`);
        if (!t.claimed) warn("Not claimed, so another agent could start it too. Set STEPHEN_SESSION first: export STEPHEN_SESSION=$(stephen session)");
      });
    }
    case "log": {
      const reply = await tool(to, "log", { task, ...(text && { did: text }), ...(opts.found && { found: opts.found }), ...(opts.next && { next: opts.next }) });
      return out(reply, () => say(`Logged on ${task}`));
    }
    case "done": {
      const reply = proof.length
        ? await tool(to, "verify", { task, evidence: proof, close: true })
        : await tool(to, "done", { task, ...(opts.because && { resolution: opts.because }) });
      out(reply, (t) => {
        if (t.status === "done") say(`Done: ${heading(t)}`);
        if (t.warning) warn(t.warning.replace("Add evidence with verify", "Next time, add --evidence"));
      });
      if (reply.status !== "done") {
        const left = reply.doneWhen.flatMap((c, n) => (c.evidence?.trim() ? [] : [`${n + 1}. ${c.text}`]));
        throw new Failure(`${reply.key} is in Verify, not Done. Evidence is missing for:\n${left.join("\n")}`);
      }
    }
  }
}

run(process.argv.slice(2), process.env).catch((e) => {
  warn(e instanceof Failure ? `stephen: ${e.message}` : `stephen: ${e?.stack ?? e}`);
  process.exitCode = e instanceof Failure ? e.code : 1;
});
