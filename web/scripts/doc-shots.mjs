/**
 * Retake the docs screenshots (docs/images) from the offline demo, light
 * and dark. Used by docs/*.md, which the website publishes. Run it after a
 * visible UI change:
 *
 *   bun run dev --port 5199                         # in one terminal
 *   npm i --no-save --prefix /tmp/shots playwright  # once, anywhere outside the repo
 *   PLAYWRIGHT=/tmp/shots node scripts/doc-shots.mjs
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
mkdirSync(out, { recursive: true });

const project = async (p, name, tab) => {
  await p.click(`.navprojects button:has-text("${name}")`);
  await p.click(`nav.seg button:has-text("${tab}")`);
};
const box = (p, title) => p.locator("section.box", { has: p.locator(`h2:text-is("${title}")`) });

/** name -> steps, returning what to capture (default: the window). */
const SHOTS = {
  home: async () => {},
  tasks: (p) => project(p, "Tidepool", "Tasks"),
  board: async (p) => {
    await project(p, "Tidepool", "Board");
    await p.click(".boardbar input");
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
  project: (p) => project(p, "Tidepool", "Project"),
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
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme, deviceScaleFactor: 2, timezoneId: "UTC" });
      const p = await ctx.newPage();
      await p.route("**/src/data/idb.ts*", async (route) => {
        const res = await route.fetch();
        const body = await res.text();
        if (!body.includes("tokens: null")) throw new Error("idb.ts changed: update the example-token stub");
        await route.fulfill({ response: res, body: body.replace("tokens: null", `tokens: ${FAKE_TOKENS}`) });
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
