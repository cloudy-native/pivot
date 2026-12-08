// Regenerate public/og.png (1200x630) from PRODUCT after a rename.
// Usage: bun scripts/og.ts   (needs Chrome; set CHROME=/path/to/chrome if not on macOS)
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRODUCT } from "../src/config";

const root = new URL("..", import.meta.url).pathname;
const css = join(root, "node_modules/dinsor-design/dist/dinsor.css");
const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="file://${css}"><style>
html,body{margin:0;width:1200px;height:630px;overflow:hidden}
.og{box-sizing:border-box;width:1200px;height:630px;padding:96px;display:flex;flex-direction:column;justify-content:space-between}
.og .display{font-size:64px;max-width:900px}.og .lede{font-size:28px;max-width:900px;color:var(--ink-soft)}.og .overline{font-size:20px}
</style></head><body><div class="og"><div><p class="overline">${PRODUCT}</p><h1 class="display">Say what happened. ${PRODUCT} files it.</h1></div>
<p class="lede">Keyboard-first work tracking. An AI that does the busywork and shows its receipts.</p></div></body></html>`;
const file = join(mkdtempSync(join(tmpdir(), "og-")), "og.html");
writeFileSync(file, html);
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const p = Bun.spawnSync([chrome, "--headless", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files",
  `--screenshot=${join(root, "public/og.png")}`, "--window-size=1200,630", "--virtual-time-budget=2000", `file://${file}`]);
process.exit(p.exitCode ?? 1);
