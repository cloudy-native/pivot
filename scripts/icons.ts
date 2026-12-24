// Redraw the favicons and home-screen icons from logo.ts.
// Usage: bun scripts/icons.ts   (needs Chrome; set CHROME=/path/to/chrome if not on macOS)
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { iconSvg } from "../logo";

const web = join(import.meta.dir, "../web/public");
const website = join(import.meta.dir, "../website/public");
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const page = join(mkdtempSync(join(tmpdir(), "icon-")), "icon.html");

for (const dir of [web, website]) writeFileSync(join(dir, "favicon.svg"), `${iconSvg(8)}\n`);

/** Square: iOS and Android round the corners themselves. Drawn on a canvas, as Chrome's own screenshots have a smallest size. */
function png(out: string, size: number) {
  const src = `data:image/svg+xml;base64,${btoa(iconSvg().replace("<svg ", `<svg width="${size}" height="${size}" `))}`;
  writeFileSync(
    page,
    `<!doctype html><body><script>
const img = new Image();
img.onload = () => {
  const c = Object.assign(document.createElement("canvas"), { width: ${size}, height: ${size} });
  c.getContext("2d", { alpha: false }).drawImage(img, 0, 0, ${size}, ${size});
  document.body.textContent = c.toDataURL("image/png");
};
img.src = "${src}";
</script>`,
  );
  const p = Bun.spawnSync([chrome, "--headless", "--no-sandbox", "--disable-gpu", "--virtual-time-budget=5000", "--dump-dom", `file://${page}`]);
  const data = p.stdout.toString().match(/<body>data:image\/png;base64,([^<]+)/)?.[1];
  if (!data) throw new Error(`Chrome could not draw ${out}`);
  writeFileSync(out, Buffer.from(data, "base64"));
}
png(join(web, "icon-512.png"), 512);
png(join(web, "icon-192.png"), 192);
for (const dir of [web, website]) png(join(dir, "apple-touch-icon.png"), 180);
