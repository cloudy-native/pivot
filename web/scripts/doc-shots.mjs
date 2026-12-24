/**
 * Retake the docs screenshots (docs/images) from the offline demo, light
 * and dark. Used by docs/*.md, which the website publishes. Run it after a
 * visible UI change:
 *
 *   bun run dev --port 5199                         # in one terminal
 *   npm i --no-save --prefix /tmp/shots playwright  # once, anywhere outside the repo
 *   PLAYWRIGHT=/tmp/shots node scripts/doc-shots.mjs
 *
 * "hero" is the website's home page picture. It also writes where each callout
 * points to website/src/hero-spots.json, so the two can't drift apart.
 *
 * CHROME=/path/to/chrome uses an installed browser instead of Playwright's.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT ?? ".", "node_modules/"))("playwright");
const URL_ = process.env.PIVOT_URL ?? "http://localhost:5199/";
const out = fileURLToPath(new URL("../../docs/images/", import.meta.url));
const heroSpots = fileURLToPath(new URL("../../website/src/hero-spots.json", import.meta.url));
mkdirSync(out, { recursive: true });

const project = async (p, name, tab) => {
  await p.click(`.navprojects button:has-text("${name}")`);
  await p.click(`nav.seg button:has-text("${tab}")`);
};
const box = (p, title) => p.locator("section.box", { has: p.locator(`h2:text-is("${title}")`) });

/** Callout -> the elements it frames in the hero shot, after the space to leave at their sides. */
const HERO_SPOTS = {
  standup: [0, ".recs"],
  today: [0, ".homecol > .box:first-child"],
  needs: [12, ".homegrid > .box:last-child > header", ".homegrid .place:last-of-type"],
  verify: [12, '.homegrid h3.sub:text-is("Verify")', '.homegrid h3.sub:text-is("Verify") + .tlist'],
  coming: [0, ".homecol > .box:last-child"],
};
/** Sizes other than the default window. */
const VIEWPORTS = { hero: { width: 1060, height: 860 } };

/** name -> steps, returning what to capture (default: the window). */
const SHOTS = {
  home: async () => {},
  hero: async (p) => {
    await p.click('.start button:has-text("Hide")');
    await p.click(".navtoggle");
    // Two steps fit beside the rest: answer the others, and let their messages go.
    for (const key of ["TIDE-5", "TIDE-1"]) await p.click(`.homegrid li:has(.key:text-is("${key}")) button:has-text("Done my part")`);
    await p.waitForSelector(".toast", { state: "detached", timeout: 10000 });
    await p.evaluate(() => {
      scrollTo(0, 0);
      for (const el of document.querySelectorAll("main, main *")) el.scrollTop = 0;
    });
    const { width, height } = VIEWPORTS.hero;
    const spots = {};
    for (const [name, [pad, ...selectors]] of Object.entries(HERO_SPOTS)) {
      const boxes = await Promise.all(selectors.map((s) => p.locator(s).boundingBox()));
      const x = Math.min(...boxes.map((b) => b.x)) - pad;
      const y = Math.min(...boxes.map((b) => b.y)) - pad / 2;
      const right = Math.max(...boxes.map((b) => b.x + b.width)) + pad;
      const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + pad / 2;
      const pct = (n, of) => Math.round((n / of) * 10000) / 100;
      spots[name] = { x: pct(x, width), y: pct(y, height), w: pct(right - x, width), h: pct(bottom - y, height) };
    }
    writeFileSync(heroSpots, `${JSON.stringify({ width, height, spots }, null, 2)}\n`);
  },
  tasks: (p) => project(p, "Tidepool", "Tasks"),
  board: async (p) => {
    await project(p, "Tidepool", "Board");
    await p.selectOption(".boardbar .groupby", "track");
  },
  task: async (p) => {
    await project(p, "Tidepool", "Tasks");
    await p.click('li.row:has-text("fails to load in Reaper")');
    await p.waitForSelector(".panel .comments li");
  },
  evidence: async (p) => {
    await project(p, "Tidepool", "Tasks");
    await p.click('li.row:has-text("fails to load in Reaper")');
    await p.selectOption('.panel select[aria-label="Status"]', "done");
    return p.locator(".modal");
  },
  milestone: async (p) => {
    await project(p, "Tidepool", "Project");
    await p.selectOption('select[aria-label="State of 2.0.0"]', "done");
    return p.locator(".modal");
  },
  project: (p) => project(p, "Tidepool", "Project"),
  history: async (p) => {
    await project(p, "Tidepool", "History");
    await p.waitForSelector(".entries li");
  },
  river: async (p) => {
    await p.click('button.navlink[aria-label="History"]');
    await p.click('.rvopen:has-text("identical patches")');
    await p.click('.rvtoggle:has-text("identical patches")');
  },
  stage: async (p) => {
    await p.click('.recs button:has-text("Pause")');
    await p.fill(".modal textarea", "Waiting for the holiday photos from the family.");
    return p.locator(".modal");
  },
  shelf: async (p) => {
    await p.click('button.navlink[aria-label="Shelf"]');
    return box(p, "Shelf");
  },
  command: async (p) => {
    await project(p, "Tidepool", "Tasks");
    await p.keyboard.press("Control+k");
    await p.keyboard.type("release");
    return p.locator(".modal");
  },
  connect: async (p) => {
    await p.click('button.navlink[aria-label="Settings"]');
    await p.click('button:has-text("Create token")');
    await p.waitForSelector(".fresh");
    // The demo runs on localhost; show what a deployed address looks like.
    await p.$$eval("#agents pre", (els, from) => {
      for (const e of els) e.textContent = e.textContent.replaceAll(from, "https://<your-pivot>");
    }, new URL(URL_).origin);
    return p.locator(".settings > section", { has: p.locator('h2:has-text("Connect an agent")') });
  },
};

/** The offline demo has no server, so no tokens: give it an example one for the "connect" shot. */
const FAKE_TOKENS = `{
  list: async () => [],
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
    // [id, project, starts, hours, summary, [hours in, task, change], state]; no summary: yours, or not wrapped up.
    const rows = [
      ["s1", "p1", (Date.now() - nine) / HOUR - 0.6, 0.5, "", [[0.02, 15, status("ready", "doing")], [0.4, 15, log("Callouts placed for the first 2 minutes. Next: the patch generator section.")]], "running"],
      ["s2", "p2", -3, 0.8, "Planned 7 dinners from one fridge photo; 6 use only what is there", [[0.6, 19, log("6 of 7 plans use only fridge items.")], [0.7, 19, status("doing", "done")]]],
      ["s3", "p6", -13, 0.4, "Three of the five podcasts publish transcripts", [[0.1, 29, status("ready", "doing")], [0.38, 29, status("doing", "done")]]],
      ["s4", "p1", -16, 1.2, "Built and signed Tidepool 2.0.0-rc2 for Windows and macOS", [[0.9, 3, build("Tidepool 2.0.0-rc2 installers")], [1.1, 3, status("doing", "done")]]],
      ["s5", "p1", -20, 0.7, "Fixed the identical patches: ten generations, ten different results", [
        [0.35, 8, { kind: "link", action: "created", title: "PR 47: Seed the sampler per generation", fields: [] }],
        [0.5, 8, { kind: "task", action: "changed", fields: [{ field: "doneWhen", from: [{ text: "Unit test added", evidence: null }], to: [{ text: "Unit test added", evidence: "CI run, all tests pass" }] }] }],
        [0.55, 8, status("verify", "done")], [0.65, 13, status("ready", "needs_you")]]],
      ["s6", "p2", -23, 0.3, "", [[0.02, 19, status("ready", "doing")], [0.27, 19, log("Prompt v2 drafted, not run yet.")]], "stopped"],
      ["y1", "p1", -38.5, 0.01, "", [[0.01, 1, status("needs_you", "done")]], "human"],
      ["s7", "p1", -47, 2, "Delay-loaded the Rust DLL, added loader tests and built rc1", [[1.3, 1, log("The build copied to Program Files (x86), so Reaper loaded a stale copy.")], [1.9, 3, build("Tidepool 2.0.0-rc1 installers")], [2, 1, status("doing", "needs_you")]]],
      ["s8", "p3", -130, 0.9, "Captioned 62 of the best 200 photos, then needed a cover", [[0.8, 22, log("62 captions written.")], [0.9, 24, status("ready", "needs_you")]]],
      ["s9", "p1", -150, 1, "Made the editor scale to low-resolution screens", []],
    ];
    const looked = iso(-38);
    const waits = [[1, "p1", -45, -38.49], [13, "p1", -19.35, null], [24, "p3", -129.1, null], [5, "p1", -160, null]].map(([n, projectId, since, until]) => {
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
        startedAt: iso(h), lastAt: iso(h + long),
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
}`;

/** Playwright writes PNG or JPEG only; Chrome's canvas encodes WebP. */
async function toWebp(p, png) {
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

const only = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ["--no-sandbox"] });
await Promise.all(
  ["light", "dark"].map(async (colorScheme) => {
    for (const [name, steps] of Object.entries(SHOTS)) {
      if (only.length && !only.includes(name)) continue;
      const ctx = await browser.newContext({ viewport: VIEWPORTS[name] ?? { width: 1440, height: 900 }, colorScheme, deviceScaleFactor: 2, timezoneId: "UTC" });
      const p = await ctx.newPage();
      await p.route("**/src/data/idb.ts*", async (route) => {
        const res = await route.fetch();
        const body = await res.text();
        if (!body.includes("tokens: null") || !body.includes("history: null")) throw new Error("idb.ts changed: update the example stubs");
        const stubbed = body.replace("tokens: null", () => `tokens: ${FAKE_TOKENS}`).replace("history: null", () => `history: ${FAKE_HISTORY}`);
        await route.fulfill({ response: res, body: stubbed });
      });
      await p.goto(URL_);
      await p.waitForSelector(".ws");
      const target = (await steps(p)) ?? p;
      await p.mouse.move(0, 0);
      await p.waitForTimeout(300);
      const png = await target.screenshot({ animations: "disabled", caret: "hide" });
      writeFileSync(join(out, `${name}-${colorScheme}.webp`), await toWebp(p, png));
      await ctx.close();
    }
  }),
);
await browser.close();
console.log(`Wrote screenshots to ${out}`);
