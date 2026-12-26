/**
 * The offline demo, opened for a picture or a clip (doc-shots.mjs, doc-clips.mjs):
 * example answers for what only a server has, a fixed moment, and a way to show
 * the workspace as it is after an agent worked.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT ?? ".", "node_modules/"))("playwright");
export const URL_ = process.env.PIVOT_URL ?? "http://localhost:5199/";
/** When every picture is taken, so that retaking one changes only what changed in the app. */
const NOW = new Date(process.env.NOW ?? "2026-12-24T10:30:00Z");

export const launch = (args = []) => chromium.launch({ executablePath: process.env.CHROME || undefined, args: ["--no-sandbox", ...args] });

/** The offline demo has no server, so no tokens: give it an example one for the "connect" shot. */
const FAKE_TOKENS = `{
  list: async () => !localStorage.getItem("example.tokens") ? [] : [
    { id: "t2", name: "Claude (claude.ai)", scope: "write", signedIn: true, createdAt: "2026-12-02T08:00:00Z", lastUsedAt: "2026-12-24T07:10:00Z" },
    { id: "t3", name: "Claude Code on MacBook", scope: "write", createdAt: "2026-11-18T08:00:00Z", lastUsedAt: "2026-12-24T09:54:00Z" },
    { id: "t4", name: "Status screen", scope: "read", createdAt: "2026-11-20T08:00:00Z", lastUsedAt: "2026-12-23T22:00:00Z" },
  ],
  create: async (name, scope) => ({ id: "t1", name, scope, token: "pvt_example0000000000000000", createdAt: new Date().toISOString(), lastUsedAt: null }),
  revoke: async () => {},
}`;

/** Nor does it keep a history: an example day and a half, for the "history" shot (Change in src/data/types.ts). */
const FAKE_HISTORY = `{
  list: async (q) => {
    const issues = await tx(["issues"], "readonly", (s) => all(s.issues));
    const start = new Date(new Date().toISOString().slice(0, 10) + "T09:00:00Z").getTime();
    const claude = { via: "agent", agent: "Claude Code" };
    const field = (field, from, to) => ({ field, from, to });
    const mine = issues.filter((i) => i.projectId === (q.project ?? "p1"));
    const on = (n) => (n === 1 ? mine.find((i) => i.summary.includes("Reaper")) : mine[n]);
    const rows = [
      [0.7, { ...claude, kind: "task", action: "changed", fields: [field("status", "doing", "verify")] }, 1],
      [0.6, { ...claude, kind: "link", action: "created", title: "PR 42: Delay-load the core", fields: [field("url", null, "https://github.com/tidepool/tidepool/pull/42")] }, 1],
      [0.5, { ...claude, kind: "log", action: "created", title: "Loader tests pass in CI. Built rc1 for the check in Reaper." }, 1],
      [0.1, { kind: "task", action: "changed", fields: [field("priority", "medium", "high"), field("milestone", null, "2.0.0")] }, 2],
      [-15, { kind: "block", action: "created", title: on(4).key + " " + on(4).summary }, 3],
      [-16, { kind: "project", action: "changed", title: "Tidepool", itemId: q.project, fields: [field("rules", "Never push tags.", "Never push tags. Batch CI runs.")] }],
      [-17, { kind: "task", action: "created", fields: [field("status", null, "ready")] }, 5],
    ];
    return {
      changes: rows.map(([h, c, n], id) => ({
        id: String(id), at: new Date(start + h * 3600000).toISOString(), memberId: "u1", via: "app", agent: "", sessionId: null,
        projectId: q.project ?? "p1", fromProjectId: null, itemId: null, issueId: n ? on(n).id : null, key: n ? on(n).key : "",
        title: n ? on(n).summary : "", fields: [], ...c,
      })),
      next: null, recordedFrom: null,
    };
  },
  seen: async () => {},
  sessions: async (q) => {
    const issues = await tx(["issues"], "readonly", (s) => all(s.issues));
    const HOUR = 3600000;
    const nine = new Date(new Date().toISOString().slice(0, 10) + "T09:00:00Z").getTime();
    const iso = (h) => new Date(nine + h * HOUR).toISOString();
    const status = (from, to) => ({ kind: "task", action: "changed", fields: [{ field: "status", from, to }] });
    const log = (title) => ({ kind: "log", action: "created", title });
    const build = (title) => ({ kind: "artifact", action: "created", title, itemId: "a1" });
    // The film's own day. [id, project, starts, hours, summary, [hours in, task, change], state]
    const rows = [
      ["s1", "p1", 7.4, 0.9, "Preset browser finds a preset as you type", [[0.1, 5, status("ready", "doing")], [0.8, 5, status("doing", "verify")]]],
      ["s2", "p3", 6.6, 0.7, "Rain kept. Windscreen wipers added to go with it", [[0.6, 10, status("doing", "done")]]],
      ["s3", "p2", 5.2, 0.6, "Alarm rings on a locked phone. Tested by a human", [[0.5, 8, status("doing", "done")]]],
      ["s4", "p1", 4.8, 0.5, "Long, glassy tail set as the default for Freeze", [[0.2, 4, status("ready", "needs_you")], [0.45, 4, status("needs_you", "done")]]],
      ["s5", "p1", 1.1, 1.3, "Fixed the click when Freeze lets go", [[0.05, 3, status("ready", "doing")], [1.2, 3, status("verify", "done")]]],
    ];
    const COST = { s1: 1.12, s2: 0.42, s3: 0.31, s4: 0.58, s5: 1.84 };
    const looked = iso(-14);
    const waits = [[4, "p1", 5.0, 5.25]].map(([n, projectId, since, until]) => {
      const i = issues.find((x) => x.id === "i" + n);
      return { key: i.key, title: i.summary, issueId: i.id, projectId, since: iso(since), until: until && iso(until) };
    });
    const is = {
      finished: (c) => c.fields.some((f) => f.to === "done"),
      builds: (c) => c.kind === "artifact",
      waiting: (c) => c.fields.some((f) => f.to === "needs_you") && waits.some((w) => !w.until && w.issueId === c.issueId),
      stopped: (c, state) => state === "stopped",
    };
    const items = rows.map(([id, projectId, h, long, summary, changes, state = "wrapped"]) => {
      const you = state === "human";
      return {
        id, projectId, summary, type: you ? "human" : "session", state: you ? "wrapped" : state, memberId: "u1", agent: you ? "" : "Claude Code",
        startedAt: iso(h), lastAt: iso(h + long), costUsd: COST[id] ?? null,
        changes: changes.map(([at, n, c], k) => {
          const i = issues.find((x) => x.id === "i" + n);
          return {
            id: id + k, at: iso(h + at), memberId: "u1", via: you ? "app" : "agent", agent: you ? "" : "Claude Code", sessionId: you ? null : id,
            projectId, fromProjectId: null, itemId: i.id, issueId: i.id, key: i.key, title: i.summary, task: i.summary, fields: [], ...c,
          };
        }),
      };
    });
    const since = (k, x, c) => k === "waiting" || c.at >= looked;
    const only = (k) => items.map((x) => ({ ...x, changes: x.changes.filter((c) => since(k, x, c) && is[k](c, x.state)) })).filter((x) => x.changes.length);
    const n = (k) => new Set(only(k).flatMap((x) => (k === "stopped" ? [x.id] : x.changes.map((c) => c.issueId)))).size;
    return {
      items: (q.kind ? only(q.kind) : items).map((x) => ({ ...x, total: x.changes.length })), next: null, waits, lastLooked: looked, recordedFrom: iso(-140),
      summary: { since: looked, changes: 20, finished: n("finished"), builds: n("builds"), stopped: n("stopped"), waiting: waits.filter((w) => !w.until).length },
    };
  },
  costs: async () => {
    const monday = new Date();
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const weeks = Array.from({ length: 8 }, (_, n) => new Date(monday.getTime() - n * 7 * 86400000).toISOString().slice(0, 10));
    const of = (projectId, rows) => rows.map(([n, usd, said, sessions]) => ({ projectId, week: weeks[n], usd, said, sessions }));
    return {
      weeks,
      costs: [
        ...of("p1", [[0, 5.36, 3, 5], [1, 7.9, 6, 6], [2, 4.15, 4, 5], [4, 9.2, 7, 7]]),
        ...of("p2", [[0, 0.42, 1, 2], [1, 1.1, 2, 2]]),
        ...of("p3", [[0, 0.95, 1, 1], [3, 2.6, 3, 3], [5, 3.4, 4, 4]]),
        ...of("p6", [[0, 0.31, 1, 1], [1, null, 0, 1]]),
      ],
    };
  },
}`;

/** Notifications and GitHub, connected. */
const FAKE_PUSH = `{ key: async () => ({ key: null }), add: async () => {}, remove: async () => {}, test: async () => ({ sent: 1 }) }`;
const FAKE_GITHUB = `{
  status: async () => ({ available: true, connection: { slug: "stephen-example", owner: "example", login: "example", installed: true, error: null, readAt: new Date(Date.now() - 120000).toISOString(), connectedAt: new Date().toISOString(), repos: 2, lacks: [] } }),
  refresh: async () => ({ changed: false }),
}`;

/** Builds that tasks wait for: rows a picture leaves in localStorage. */
const FAKE_BUILDS = `JSON.parse(localStorage.getItem("example.builds") ?? "[]")`;

/** Files of the app served with an example in place of "there is no server". */
const STUBS = {
  "**/src/data/idb.ts*": [
    ["tokens: null", `tokens: ${FAKE_TOKENS}`],
    ["history: null", `history: ${FAKE_HISTORY}`],
    ["push: null", `push: ${FAKE_PUSH}`],
    ["github: null", `github: ${FAKE_GITHUB}`],
    ['tx(STORES, "readonly", async (s) => ({', `tx(STORES, "readonly", async (s) => ({ builds: ${FAKE_BUILDS},`],
    ["blocks: (await", `builds: ${FAKE_BUILDS}.filter((b) => b.issueId === id), blocks: (await`],
  ],
  "**/src/data/backend.ts*": [
    ["export function trackerApi() {", "export function trackerApi() { return { teams: async () => [], page: async () => ({}) };"],
    ["export function apiCaller(onWaking) {", `export function apiCaller() { return async () => ({ name: "Claude", host: "claude.ai", local: false, write: true });`],
  ],
};

/** A new visitor's demo, in the light theme: the website and the README have no dark one. */
export async function openDemo(browser, { viewport = { width: 1440, height: 900 }, phone = false } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: "light", deviceScaleFactor: 2, timezoneId: "UTC", isMobile: phone, hasTouch: phone });
  await ctx.clock.install({ time: NOW });
  await ctx.addInitScript(() => { for (const [k, v] of [["platform", "MacIntel"], ["userAgent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140"]]) Object.defineProperty(Navigator.prototype, k, { get: () => v }); });
  const p = await ctx.newPage();
  for (const [file, swaps] of Object.entries(STUBS))
    await p.route(file, async (route) => {
      const res = await route.fetch();
      let body = await res.text();
      for (const [from, to] of swaps) {
        if (!body.includes(from)) throw new Error(`${file} changed: update the example for "${from}"`);
        body = body.replace(from, () => to);
      }
      await route.fulfill({ response: res, body });
    });
  await p.goto(URL_);
  await p.waitForSelector(".ws");
  return p;
}

/**
 * Change the demo's database, then load it again: the app as it is after an
 * agent worked. `change` is { store: { key: patch } } for rows that are there,
 * and `add` { store: [row] }. Tasks go by key (TIDE-4), projects by TIDE, the
 * rest by id. "@-2" in a value is a moment, in hours from now.
 */
export async function after(p, { change = {}, add = {}, clear = [] }) {
  await p.evaluate(
    async ({ change, add, clear }) => {
      const moment = (v) =>
        typeof v === "string" && /^@-?[\d.]+$/.test(v)
          ? new Date(Date.now() + Number(v.slice(1)) * 3600000).toISOString()
          : Array.isArray(v) ? v.map(moment)
          : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, moment(x)]))
          : v;
      const req = (r) => new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
      const db = await req(indexedDB.open("pivot-demo"));
      const tx = db.transaction([...db.objectStoreNames], "readwrite");
      const ids = Object.fromEntries(
        [...(await req(tx.objectStore("issues").getAll())), ...(await req(tx.objectStore("projects").getAll()))].map((r) => [r.key, r.id]),
      );
      const id = (row) => Object.fromEntries(Object.entries(moment(row)).map(([k, v]) => [k, typeof v === "string" && v.startsWith("#") ? ids[v.slice(1)] : v]));
      for (const s of clear) tx.objectStore(s).clear();
      for (const [store, rows] of Object.entries(change))
        for (const [key, patch] of Object.entries(rows)) {
          const cur = await req(tx.objectStore(store).get(ids[key] ?? key));
          if (!cur) throw new Error(`No ${key} in ${store}`);
          tx.objectStore(store).put({ ...cur, ...id(patch) });
        }
      for (const [store, rows] of Object.entries(add)) for (const r of rows) tx.objectStore(store).put(id(r));
      await new Promise((ok, no) => ((tx.oncomplete = ok), (tx.onabort = () => no(tx.error))));
      db.close();
    },
    { change, add, clear },
  );
  await p.reload();
  await p.waitForSelector(".ws");
}

export const project = async (p, name, tab) => {
  await p.click(`.navprojects button:has-text("${name}")`);
  await p.click(`nav.seg button:has-text("${tab}")`);
};
export const box = (p, title) => p.locator("section.box", { has: p.locator(`h2:text-is("${title}")`) });
export const nav = (p, label) => p.click(`button.navlink[aria-label="${label}"]`);
/** A task, open in its panel. */
export const task = async (p, key) => {
  await p.goto(`${URL_}t/${key}`);
  await p.waitForSelector(".panel .comments", { state: "attached" });
};

/** Playwright writes PNG or JPEG only; Chrome's canvas encodes WebP. */
export async function toWebp(p, png) {
  const url = await p.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext("2d").drawImage(img, 0, 0);
    return c.toDataURL("image/webp", 0.82);
  }, png.toString("base64"));
  return Buffer.from(url.split(",")[1], "base64");
}
