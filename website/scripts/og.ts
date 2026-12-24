// Redraw public/og.png (1200x630), the picture shown when a link is shared.
// Usage: bun scripts/og.ts   (needs Chrome; set CHROME=/path/to/chrome if not on macOS)
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOGO_VIEWBOX, logoMarkup } from "../../logo";
import { PRODUCT } from "../src/config";

const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;box-sizing:border-box;width:1200px;height:630px;padding:80px;display:flex;flex-direction:column;justify-content:space-between;background:#f4f5f7;color:#1b1d21;font:34px/1.4 system-ui,sans-serif}
h1{font-size:92px;line-height:1;letter-spacing:-.045em;font-weight:800;margin:0}b{font-size:40px;display:flex;align-items:center;gap:14px}p{margin:0;color:#5e6673}
</style><b><svg height="56" viewBox="${LOGO_VIEWBOX}">${logoMarkup("#3b5bdb", "#f08c00")}</svg>${PRODUCT}</b><h1>Not your 1990s ticket tracker.</h1><p>Built from the ground up for the agentic age. Free.</p>`;
const file = join(mkdtempSync(join(tmpdir(), "og-")), "og.html");
writeFileSync(file, html);
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const out = join(import.meta.dir, "../public/og.png");
const p = Bun.spawnSync([chrome, "--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", `--screenshot=${out}`, "--window-size=1200,630", `file://${file}`]);
process.exit(p.exitCode ?? 1);
