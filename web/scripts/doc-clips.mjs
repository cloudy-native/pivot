/**
 * Record the docs' short clips (docs/images/clip-*.mp4) from the offline demo,
 * light and dark, each with a still (.webp) for where a clip can't or shouldn't
 * play. Set up as for doc-shots.mjs, and it needs ffmpeg:
 *
 *   PLAYWRIGHT=/tmp/shots node scripts/doc-clips.mjs [name...]
 *
 * Keep a clip to one action and under 8 seconds: check-dist.ts in website/
 * refuses files over 300 KB.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, nav, openDemo, project, task, toWebp } from "./doc-demo.mjs";

const out = fileURLToPath(new URL("../../docs/images/", import.meta.url));
const SIZE = { width: 960, height: 600 };
/** Five columns need more room. The same shape, so every clip is as large on the page. */
const SIZES = { board: { width: 1200, height: 750 } };

/** A pointer the recording can see, moved like a hand would. */
async function hand(p) {
  await p.evaluate(() => {
    const c = document.createElement("div");
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2l14 8-6.2 1.6L7.6 17z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    c.style.cssText = "position:fixed;left:0;top:0;z-index:9999;pointer-events:none;transform:translate(620px,420px)";
    document.body.append(c);
    const go = (e) => (c.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`);
    for (const t of ["mousemove", "dragover"]) document.addEventListener(t, go, true);
    document.addEventListener("mousedown", () => c.firstChild.animate([{ transform: "scale(.75)" }, { transform: "none" }], 250), true);
  });
  let at = { x: 623, y: 422 };
  const to = async (locator, dx = 0.5, dy = 0.5) => {
    const b = await locator.boundingBox();
    const end = { x: b.x + b.width * dx, y: b.y + b.height * dy };
    for (let i = 1; i <= 24; i++) {
      const t = i / 24;
      const ease = t * t * (3 - 2 * t);
      await p.mouse.move(at.x + (end.x - at.x) * ease, at.y + (end.y - at.y) * ease);
      await p.waitForTimeout(16);
    }
    at = end;
  };
  return {
    to,
    click: async (locator) => {
      await to(locator);
      await p.waitForTimeout(150);
      await p.mouse.down();
      await p.mouse.up();
    },
  };
}

const wait = (p, ms) => p.waitForTimeout(ms);
const type = (p, text) => p.keyboard.type(text, { delay: 45 });

/** Clips where nothing is pressed: no pointer. */
const HANDS_OFF = ["command", "live"];

/** name -> [get ready, then do it on camera]. `still()` marks the moment for the still. */
const CLIPS = {
  answer: [
    async (p) => {
      await p.click('.start button:has-text("Hide")');
      await p.click(".navtoggle");
    },
    async (p, h, still) => {
      await wait(p, 700);
      await h.to(p.locator('.answers button:has-text("A synth that writes")'));
      still();
      await wait(p, 350);
      await h.click(p.locator('.answers button:has-text("A synth that writes")'));
      await wait(p, 2200);
    },
  ],
  evidence: [
    async (p) => {
      await p.click(".navtoggle");
      await task(p, "TIDE-8");
    },
    async (p, h, still) => {
      await wait(p, 500);
      await h.click(p.locator(".panel .donewhen .evidence").nth(1));
      await type(p, "PR 47, 14 tests passed");
      await wait(p, 300);
      await p.keyboard.press("Enter");
      await p.waitForSelector(".panel .offer");
      still();
      await wait(p, 700);
      await h.click(p.locator(".panel .offer button"));
      await wait(p, 1500);
    },
  ],
  board: [
    async (p) => {
      await p.click(".navtoggle");
      await p.goto(new URL("/p/TIDE/board", p.url()).href);
      await p.waitForSelector(".bcard");
    },
    async (p, h, still) => {
      const card = p.locator('.bcard:has(.key:text-is("TIDE-6"))');
      await wait(p, 500);
      await h.to(card);
      await p.mouse.down();
      await h.to(p.locator('.col[data-status="Doing"]').first(), 0.5, 0.2);
      await wait(p, 300);
      still();
      await wait(p, 300);
      await p.mouse.up();
      await wait(p, 1600);
    },
  ],
  command: [
    async (p) => {
      await project(p, "Tidepool", "Tasks");
      await p.click(".navtoggle");
    },
    async (p, h, still) => {
      await wait(p, 600);
      await p.keyboard.press("Control+k");
      await wait(p, 500);
      await type(p, "regression");
      await wait(p, 400);
      still();
      await wait(p, 700);
      await p.keyboard.press("Enter");
      await wait(p, 1600);
    },
  ],
  live: [
    async (p) => {
      await p.click(".navtoggle");
      await nav(p, "History");
      await p.waitForSelector(".rvitem");
    },
    async (p, h, still) => {
      await wait(p, 900);
      await p.evaluate(async () => {
        localStorage.setItem("example.arrived", "1");
        (await import("/src/app/store.ts")).setSavedAt({ live: true });
      });
      await wait(p, 1100);
      still();
      await wait(p, 2200);
    },
  ],
};

async function record(browser, name, colorScheme) {
  const [ready, act] = CLIPS[name];
  const size = SIZES[name] ?? SIZE;
  const p = await openDemo(browser, { colorScheme, viewport: size });
  const dir = mkdtempSync(join(tmpdir(), "clip-"));
  try {
    await ready(p);
    const h = HANDS_OFF.includes(name) ? null : await hand(p);
    await wait(p, 400);
    const cdp = await p.context().newCDPSession(p);
    const frames = [];
    let mark = 0;
    cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      frames.push({ at: metadata.timestamp, data });
      void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: size.width * 2, maxHeight: size.height * 2 });
    await act(p, h, () => (mark = Date.now() / 1000));
    const end = Date.now() / 1000;
    await cdp.send("Page.stopScreencast");
    if (!mark) throw new Error("still() was never called");
    // Chrome sends a frame when something changed: each lasts until the next.
    const list = frames.map((f, i) => {
      const file = join(dir, `${String(i).padStart(4, "0")}.jpg`);
      writeFileSync(file, Buffer.from(f.data, "base64"));
      return `file '${file}'\nduration ${Math.max(0.001, (frames[i + 1]?.at ?? end) - f.at).toFixed(4)}`;
    });
    writeFileSync(join(dir, "list"), `${list.join("\n")}\nfile '${join(dir, `${String(frames.length - 1).padStart(4, "0")}.jpg`)}'\n`);
    const file = join(out, `clip-${name}-${colorScheme}`);
    execFileSync("ffmpeg", [
      "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", join(dir, "list"),
      "-vf", `fps=30,scale=1536:-2:flags=lanczos,format=yuv420p`, "-c:v", "libx264", "-preset", "veryslow", "-crf", "27", "-movflags", "+faststart", `${file}.mp4`,
    ]);
    const shown = frames.filter((f) => f.at <= mark).at(-1) ?? frames[0];
    writeFileSync(`${file}.webp`, await toWebp(p, Buffer.from(shown.data, "base64")));
    return { name, colorScheme, frames: frames.length, seconds: (end - frames[0].at).toFixed(1) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await p.context().close();
  }
}

const only = process.argv.slice(2);
// Without the flag, what Chrome sends while recording is half the size.
const browser = await launch(["--force-device-scale-factor=2"]);
// One at a time: recording is in real time.
for (const name of Object.keys(CLIPS))
  if (!only.length || only.includes(name)) for (const scheme of ["light", "dark"]) console.log(await record(browser, name, scheme));
await browser.close();
