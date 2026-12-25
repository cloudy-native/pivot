/**
 * Retake the docs screenshots (docs/images) from the offline demo. Used by
 * docs/*.md, which the website publishes. Run it after a visible UI change:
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
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, box, launch, nav, openDemo, project, task, toWebp, URL_ } from "./doc-demo.mjs";

const out = fileURLToPath(new URL("../../docs/images/", import.meta.url));
const heroSpots = fileURLToPath(new URL("../../website/src/hero-spots.json", import.meta.url));
mkdirSync(out, { recursive: true });

/** Callout -> the elements it frames in the hero shot, after the space to leave at their sides. */
const HERO_SPOTS = {
  standup: [0, ".recs"],
  today: [0, ".homecol > .box:first-child"],
  needs: [12, ".homegrid > .box:last-child > header", ".homegrid .place:last-of-type"],
  verify: [12, '.homegrid h3.sub:text-is("Verify")', '.homegrid h3.sub:text-is("Verify") + .tlist'],
  coming: [0, ".homecol > .box:last-child"],
  recent: [0, ".recent"],
};
/** Sizes other than the default window. */
const PHONE = { width: 390, height: 760 };
/** For one box: its text comes out about as large as the text around the picture. */
const NARROW = { width: 1000, height: 900 };
const VIEWPORTS = {
  hero: { width: 1060, height: 960 },
  recent: NARROW,
  blocked: NARROW,
  shelf: NARROW,
  alltasks: { width: 1100, height: 620 },
  cost: { width: 1100, height: 640 },
  "words-project": { width: 1100, height: 600 },
  "words-task": { width: 1100, height: 1000 },
  "skill-standup": { width: 1100, height: 520 },
  "skill-checkin": NARROW,
  "skill-shelve-project": NARROW,
  "skill-triage-ideas": NARROW,
  "skill-weekly-review": NARROW,
  "skill-milestone": { width: 1100, height: 640 },
  "skill-revive": { width: 1100, height: 440 },
  "skill-new-project": { width: 1200, height: 1010 },
  "skill-whats-changed": { width: 1100, height: 640 },
  import: { width: 1100, height: 760 },
  start: { width: 1240, height: 520 },
  "phone-home": PHONE,
  "phone-task": PHONE,
};

/** Part of the window: an element, only as far down as the end of `last`, with `pad` around it. */
const part = async (el, { last, pad = 0 } = {}) => {
  const a = await el.boundingBox();
  const b = last && (await last.boundingBox());
  return { clip: { x: a.x - pad, y: a.y - pad, width: a.width + 2 * pad, height: (b ? b.y + b.height + 14 - a.y : a.height) + 2 * pad } };
};
/** A task's panel down to its checks. */
const checks = async (p, key) => {
  await p.setViewportSize({ width: 1100, height: 1000 });
  await task(p, key);
  return part(p.locator(".panel"), { last: p.locator(".panel .donewhen") });
};
/** A row for `add`, with what every project or task has. */
const newProject = (id, key, short, color, name, rest) => ({
  id, key, short, color, name, nextNumber: 1, stage: "spark", stageNote: "", stageAt: "@-1", wakeOn: null, idleDays: 14, brief: "", rules: "",
  createdAt: "@-1", activeAt: "@-1", checkWarnings: true, notify: true, demo: true, ...rest,
});
const newTask = (projectId, key, rank, summary, rest) => ({
  id: key, projectId, key, rank, summary, type: "task", description: "", status: "ready", priority: "medium", assigneeId: null, reporterId: "u1",
  trackId: null, milestoneId: null, needsWhere: null, needsStep: "", needsChoices: [], answered: null, doneWhen: [], resolution: "", supersededBy: null,
  labels: [], createdAt: "@0", updatedAt: "@0", ...rest,
});
/** TIDE-6 waits for a task that needs you, one under way, a build that failed and one that passed; TIDE-4 for a running build. */
const waiting = async (p) => {
  const build = (issueId, workflow, state, job = "") => ({
    id: `${issueId}${workflow}`, issueId, name: `${workflow} on v2.0.0`, repository: "example/tidepool", workflow, kind: "ref", target: "v2.0.0", state, job, url: "https://github.com/example/tidepool/actions",
  });
  await p.evaluate((b) => localStorage.setItem("example.builds", JSON.stringify(b)), [
    build("i6", "release.yml", "failed", "notarize"), build("i6", "docs.yml", "passed"), build("i4", "ci.yml", "running"),
  ]);
  await after(p, { add: { links: [{ from: "#TIDE-1", to: "#TIDE-6" }, { from: "#TIDE-3", to: "#TIDE-6" }] } });
};
const DAY = "2026-12-24";
const planned = (issueId, slot, ord, carried = 0) => ({ day: DAY, issueId, slot, ord, carried });
const setting = (p, title) => p.locator(".settings > section", { has: p.locator(`h2:has-text("${title}")`) });

/** Number things on screen, for the key below the picture: [n, locator] at its corner, or [n, locator, "left" or "right"]. */
const number = async (p, marks) => {
  for (const [n, el, side] of marks) {
    const b = await el.boundingBox();
    if (!b) throw new Error(`Nothing to number ${n}`);
    await p.evaluate(
      ([n, x, y]) => {
        const i = document.createElement("i");
        i.textContent = n;
        i.style.cssText = `position:fixed;z-index:99;left:${x}px;top:${y}px;transform:translate(-50%,-50%);width:20px;height:20px;border-radius:50%;background:#ff7043;color:#1b1d21;font:700 12px/20px system-ui;text-align:center;box-shadow:0 0 0 2px #fff`;
        document.body.append(i);
      },
      [n, side === "left" ? b.x - 14 : side === "right" ? b.x + b.width + 14 : b.x, side ? b.y + b.height / 2 : b.y],
    );
  }
};

/** name -> steps, returning what to capture (default: the window). */
const SHOTS = {
  home: async () => {},
  hero: async (p) => {
    await p.click('.start button:has-text("Hide")');
    await p.click(".navtoggle");
    // Two steps fit beside the rest: answer the others, and let their messages and the selection go.
    for (const key of ["TIDE-5", "TIDE-1"]) await p.click(`.homegrid li:has(.key:text-is("${key}")) button:has-text("Done my part")`);
    await p.reload();
    await p.waitForSelector(".recent li");
    const { width, height } = VIEWPORTS.hero;
    const spots = {};
    for (const [name, [pad, ...selectors]] of Object.entries(HERO_SPOTS)) {
      const boxes = await Promise.all(selectors.map((s) => p.locator(s).boundingBox()));
      const x = Math.min(...boxes.map((b) => b.x)) - pad;
      const y = Math.min(...boxes.map((b) => b.y)) - pad / 2;
      const right = Math.max(...boxes.map((b) => b.x + b.width)) + pad;
      const bottom = Math.min(height - 6, Math.max(...boxes.map((b) => b.y + b.height)) + pad / 2);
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
  connect: async (p) => {
    await p.click('button.navlink[aria-label="Settings"]');
    await p.click('button:has-text("Create token")');
    await p.waitForSelector(".fresh");
    // The demo runs on localhost; show what a deployed address looks like.
    await p.$$eval("#agents pre", (els, from) => {
      for (const e of els) e.textContent = e.textContent.replaceAll(from, "https://<your-stephen>");
    }, new URL(URL_).origin);
    return p.locator(".settings > section", { has: p.locator('h2:has-text("Connect an agent")') });
  },
  needs: async (p) => box(p, "Needs you"),
  recent: async (p) => {
    await p.waitForSelector(".recent li");
    return box(p, "Since yesterday");
  },
  alltasks: async (p) => {
    await nav(p, "Tasks");
    await p.selectOption('.filters select[aria-label="Status"]', "open");
  },
  blocked: async (p) => {
    await waiting(p);
    await project(p, "Tidepool", "Tasks");
    return p.locator("section.trackgroup").first();
  },
  waits: async (p) => {
    await waiting(p);
    await p.setViewportSize({ width: 1100, height: 1000 });
    await task(p, "TIDE-6");
    return part(p.locator(".panel"), { last: p.locator(".panel .beforestart") });
  },
  cost: async (p) => {
    await nav(p, "History");
    await p.click('.seg button:has-text("Cost")');
    await p.waitForSelector(".costs table");
    return part(p.locator(".costs"), { last: p.locator(".costs > p") });
  },
  github: async (p) => {
    await nav(p, "Settings");
    await p.waitForSelector("#github b");
    return p.locator("#github");
  },
  prs: async (p) => {
    const pr = (id, n, title, state, checks) => ({
      id, issueId: "#TIDE-3", kind: "pr", url: `https://github.com/example/tidepool/pull/${n}`, title, sessionId: "se1", createdAt: "@-20", pr: { state, checks },
    });
    await after(p, { add: { refs: [pr("r1", 48, "Sign the installer", "merged", "passed"), pr("r2", 51, "Notarize the Mac build", "open", "running")] } });
    await task(p, "TIDE-3");
    return part(p.locator(".panel .links:not(.builds)"), { pad: 12 });
  },
  workstyle: async (p) => {
    await after(p, {
      change: { users: { u1: { persona: "solo", priorities: "Tidepool 2.0 out before the end of January. The photo book can wait.", workStyle: "Small pull requests. Ask before touching CI. One next thing at a time, no estimates." } } },
    });
    await nav(p, "Settings");
    return setting(p, "How you work");
  },
  create: async (p) => {
    await project(p, "Tidepool", "Tasks");
    await p.keyboard.press("c");
    await p.fill(".modal input", "Preset names with a slash crash the export");
    await p.selectOption('.modal select[aria-label="Type"]', "bug");
    await p.selectOption('.modal select[aria-label="Track"]', { label: "Plugin" });
    return p.locator(".modal");
  },
  shortcuts: async (p) => {
    await p.keyboard.press("?");
    return part(p.locator(".modal"), { last: p.locator(".modal table") });
  },
  import: async (p) => {
    await nav(p, "Import");
    await p.click('main button:has-text("GitHub")');
    await p.fill('input[placeholder="owner/name"]', "example/tidepool");
  },
  start: async (p) => {
    await after(p, { clear: ["projects", "issues", "tracks", "milestones", "places", "artifacts", "comments", "sessions", "dayplan"] });
    await p.waitForSelector(".start");
  },
  tokens: async (p) => {
    await p.evaluate(() => localStorage.setItem("example.tokens", "1"));
    await nav(p, "Settings");
    await p.waitForSelector("#agents ul li");
    await p.$$eval("#agents pre", (els, from) => {
      for (const e of els) e.textContent = e.textContent.replaceAll(from, "https://<your-stephen>");
    }, new URL(URL_).origin);
    return p.locator("#agents");
  },
  consent: async (p) => {
    await p.evaluate(async () => {
      const main = await (await fetch("/src/main.tsx")).text();
      const solid = /import \{[^}]*render[^}]*\} from "([^"]+)"/.exec(main)[1];
      const { render, createComponent } = await import(solid);
      const { Authorize } = await import("/src/auth/Authorize.tsx");
      const root = document.getElementById("root");
      root.className = "";
      root.replaceChildren();
      render(() => createComponent(Authorize, { email: "you@example.com", onSignOut() {} }), root);
    });
    await p.waitForSelector(".signedout form");
    return p.locator(".signedout form");
  },
  "phone-home": async (p) => {
    await p.locator('.start button:has-text("Hide")').click();
    await box(p, "Needs you").evaluate((e) => e.scrollIntoView({ block: "start" }));
  },
  "phone-task": (p) => task(p, "TIDE-13"),

  // docs/words.md
  "words-project": async (p) => {
    await project(p, "Tidepool", "Tasks");
    const row = (key) => p.locator(`li.row:has(.key:text-is("${key}"))`);
    await number(p, [
      [1, p.locator(".phead .pname")],
      [2, p.locator(".phead .stagebtn")],
      [3, p.locator(".trackgroup .trackname").first(), "left"],
      [4, row("TIDE-1"), "left"],
      [5, row("TIDE-3"), "left"],
      [6, row("TIDE-3").locator(".mstone"), "left"],
      [7, row("TIDE-3").locator(".meta + * + *"), "right"],
    ]);
  },
  "words-task": async (p) => {
    await after(p, {
      change: { issues: { "TIDE-1": { doneWhen: [{ text: "macOS regression check passes", evidence: "CI run 4312: 212 tests passed" }, { text: "VST3 and CLAP load in Reaper from the release build", evidence: null }] } } },
    });
    await task(p, "TIDE-1");
    const panel = p.locator(".panel");
    await number(p, [
      [1, panel.locator(".statusrow select")],
      [2, panel.locator(".statusrow input.where")],
      [3, panel.locator(".stepedit")],
      [4, panel.locator(".donewhen li .grow").first(), "left"],
      [5, panel.locator(".donewhen li .evidence").first(), "left"],
    ]);
    return part(panel, { last: panel.locator(".donewhen") });
  },
  "words-log": async (p) => {
    await p.setViewportSize({ width: 1100, height: 1800 });
    await task(p, "TIDE-1");
    await p.waitForSelector(".panel .comments li");
    return part(p.locator(".panel .comments"), { pad: 12 });
  },
  "words-places": async (p) => {
    await project(p, "Tidepool", "Project");
    return box(p, "Places");
  },
  "words-artifacts": async (p) => {
    await project(p, "Tidepool", "Project");
    return box(p, "Artifacts");
  },
  "words-sessions": async (p) => {
    await after(p, {
      add: {
        sessions: [
          { id: "se3", projectId: "p1", memberId: "u1", agent: "Claude Code", model: "claude-opus-5-5", repo: "github.com/example/tidepool", branch: "docs/walkthrough", device: "MacBook", summary: "", costUsd: null, startedAt: "@-0.6", endedAt: null },
        ],
      },
    });
    await project(p, "Tidepool", "Project");
    await p.waitForSelector(".sessions li");
    return box(p, "Agent sessions");
  },
  "words-today": async (p) => box(p, "Today"),
  "words-coming": async (p) => box(p, "Coming up"),

  // docs/skills.md: Stephen after (once: before) the example conversation
  "skill-standup": async (p) => {
    await after(p, {
      change: {
        projects: { BOOK: { stage: "paused", stageNote: "Waiting for the holiday photos.", wakeOn: "2027-02-01", stageAt: "@0" } },
        milestones: { m4: { due: "2027-02-15" } },
        issues: { "TIDE-13": { status: "ready", needsWhere: null, needsStep: "", needsChoices: [], answered: { step: "", answer: "A synth that writes its own patches", at: "@0" } } },
      },
      clear: ["dayplan"],
      add: { dayplan: [planned("#TIDE-1", "must", 0, 2), planned("#TIDE-3", "must", 1), planned("#TIDE-13", "stretch", 2)] },
    });
    await p.click('.start button:has-text("Hide")');
  },
  "skill-checkin": async (p) => {
    await after(p, { change: { issues: { "TIDE-12": { status: "doing" } } } });
    await project(p, "Tidepool", "Tasks");
    return p.locator("section.trackgroup", { has: p.locator('.key:text-is("TIDE-12")') });
  },
  "skill-wrap-up": async (p) => {
    await after(p, {
      add: {
        sessions: [
          { id: "se3", projectId: "p1", memberId: "u1", agent: "Claude Code", model: "claude-opus-5-5", repo: "github.com/example/tidepool", branch: "docs/screenshots", device: "MacBook", summary: "Took 14 of the 20 screenshots for the 2.0 docs. Next: the patch generator pages.", costUsd: 0.86, startedAt: "@-1.2", endedAt: "@0" },
        ],
      },
    });
    await project(p, "Tidepool", "Project");
    await p.waitForSelector(".sessions li");
    return box(p, "Agent sessions");
  },
  "skill-capture": async (p) => {
    await after(p, {
      change: { projects: { TIDE: { nextNumber: 19 } } },
      add: {
        issues: [
          newTask("p1", "TIDE-18", 1, "Preset names with a slash crash the export", {
            type: "bug", trackId: "t1", doneWhen: [{ text: 'Exporting a preset named "Bass/Lead" works on macOS and Windows', evidence: null }, { text: "Unit test added", evidence: null }],
          }),
        ],
      },
    });
    return checks(p, "TIDE-18");
  },
  "skill-plan-day": async (p) => {
    await after(p, {
      clear: ["dayplan"],
      add: { dayplan: [planned("#TIDE-1", "must", 0, 2), planned("#TIDE-3", "must", 1), planned("#TIDE-6", "stretch", 2), planned("#RECIPE-3", "stretch", 3)] },
    });
    return box(p, "Today");
  },
  "skill-needs-you": async (p) => {
    await after(p, {
      change: { issues: { "TIDE-5": { status: "ready", needsWhere: null, needsStep: "", answered: { step: "", answer: "Done. Plays in Logic and in Reaper.", at: "@0" } } } },
    });
    await p.setViewportSize({ width: 1100, height: 1000 });
    await task(p, "TIDE-5");
    return part(p.locator(".panel"), { last: p.locator(".panel .answered") });
  },
  "skill-verify-task": async (p) => {
    await after(p, {
      change: {
        issues: {
          "TIDE-8": {
            status: "done",
            doneWhen: [{ text: "Ten generations at default settings are all different", evidence: "test run 2026-12-19, 10/10 distinct" }, { text: "Unit test added", evidence: "PR 47, cargo test sampler: 14 passed" }],
          },
        },
      },
    });
    return checks(p, "TIDE-8");
  },
  "skill-whats-changed": async (p) => {
    await nav(p, "History");
    await p.click('.rvsay button:has-text("finished")');
    await p.waitForSelector('.rvsay button[aria-pressed="true"]');
    await p.waitForSelector(".rvitem");
  },
  "skill-triage-ideas": async (p) => {
    const idea = (id, key, days, name, brief) => newProject(id, key, key.slice(0, 2), "#5c7cfa", name, { brief, stageAt: `@-${days * 24}`, createdAt: `@-${days * 24}` });
    await after(p, {
      add: {
        projects: [
          idea("x1", "DAILY", 12, "Patch of the day", "A new patch in your inbox every morning, made by the generator."),
          idea("x2", "LAMP", 5, "Tide lamp", "A lamp that dims and brightens with the tide at our beach."),
          idea("x3", "MUSEUM", 74, "Tab museum", "Something with old browser tabs."),
        ],
      },
    });
    await nav(p, "Ideas");
    return box(p, "Ideas");
  },
  "skill-shelve-project": async (p) => {
    await after(p, { change: { projects: { BOOK: { stage: "paused", stageNote: "Waiting for the holiday photos from the family.", wakeOn: "2027-02-01", stageAt: "@0" } } } });
    await nav(p, "Shelf");
    return box(p, "Shelf");
  },
  "skill-revive": async (p) => {
    await after(p, {
      change: { projects: { CHESS: { stage: "building", stageNote: "revived: a net that beats the old one", wakeOn: null, stageAt: "@0", activeAt: "@0", nextNumber: 4 } } },
      add: { issues: [newTask("p4", "CHESS-3", 1, "Measure a net against the last one over 200 games", { doneWhen: [{ text: "Script prints the score and the error margin", evidence: null }] })] },
    });
    await project(p, "Chess", "Tasks");
  },
  "skill-new-project": async (p) => {
    await after(p, {
      add: {
        projects: [
          newProject("x9", "TRIP", "TP", "#0c8599", "Trip planner", {
            stage: "building", nextNumber: 4, activeAt: "@0", stageAt: "@0",
            brief: "Plans a weekend by train from a budget and a mood. For me and two friends, before our spring trip.\n\nFirst version: three plans for one real weekend, with times and prices that check out.",
            rules: "Run `bun test` before every pull request.\nNever book or pay for anything.\nAsk before adding a paid API.",
          }),
        ],
        issues: ["Train times for one route", "Ask for budget and mood", "Three plans side by side"].map((t, n) => newTask("x9", `TRIP-${n + 1}`, n + 1, t, { milestoneId: "x9m" })),
        milestones: [{ id: "x9m", projectId: "x9", name: "First real weekend", description: "Three plans for one real weekend, with times and prices that check out.", due: "2027-03-01", state: "open", closedAt: null }],
        places: [
          { id: "x9a", projectId: "x9", kind: "git", location: "github.com/example/trip-planner", description: "", paths: {} },
          { id: "x9b", projectId: "x9", kind: "local", location: "~/source/trip-planner", description: "", paths: { MacBook: "~/source/trip-planner" } },
        ],
      },
    });
    await project(p, "Trip planner", "Project");
  },
  "skill-milestone": async (p) => {
    await after(p, { change: { issues: { "TIDE-12": { milestoneId: "m2" } } } });
    await project(p, "Tidepool", "Tasks");
    await p.selectOption(".groupby", "milestone");
  },
  "skill-weekly-review": async (p) => {
    await after(p, { change: { projects: { RECIPE: { stage: "building", stageAt: "@0", activeAt: "@0" } }, issues: { "TIDE-12": { status: "later" } } } });
    return box(p, "Projects");
  },
};

const only = process.argv.slice(2);
const browser = await launch();
const failed = [];
const todo = Object.entries(SHOTS).filter(([name]) => !only.length || only.includes(name));
const work = async () => {
  for (let t = todo.shift(); t; t = todo.shift()) {
    const [name, steps] = t;
    const p = await openDemo(browser, { viewport: VIEWPORTS[name], phone: VIEWPORTS[name] === PHONE });
    p.setDefaultTimeout(10000);
    try {
      const target = (await steps(p)) ?? p;
      await p.mouse.move(0, 0);
      await p.waitForTimeout(300);
      const png = await (target.clip ? p : target).screenshot({ animations: "disabled", caret: "hide", clip: target.clip });
      writeFileSync(join(out, `${name}.webp`), await toWebp(p, png));
    } catch (e) {
      failed.push(`${name}: ${e.message.split("\n")[0]}`);
    }
    await p.context().close();
  }
};
await Promise.all([work(), work(), work(), work()]);
await browser.close();
if (failed.length) {
  console.error(`Not retaken:\n${failed.join("\n")}`);
  process.exit(1);
}
console.log(`Wrote screenshots to ${out}`);
