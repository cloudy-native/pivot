// Checks the built site: every internal link and #section exists, skills match
// their digests, no inline scripts (the CSP blocks them), and pages stay small.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const DIST = new URL("../dist/", import.meta.url).pathname;
const MAX_HTML_GZ = 20 * 1024;
const MAX_JS_GZ = 20 * 1024;
const MAX_CLIP = 300 * 1024;
/** The home page's film. It loads only when someone presses play. */
const MAX_FILM = 15 * 1024 * 1024;
const files = readdirSync(DIST, { recursive: true, encoding: "utf8" }).filter((f) => statSync(join(DIST, f)).isFile());
const problems: string[] = [];
const read = (f: string) => readFileSync(join(DIST, f), "utf8");
const gz = (f: string) => gzipSync(readFileSync(join(DIST, f)), { level: 9 }).length;

for (const f of files.filter((f) => f.endsWith(".html"))) {
  const html = read(f);
  if (/<script(?![^>]*(type="speculationrules"|src="))/.test(html)) problems.push(`${f}: inline script`);
  if (gz(f) > MAX_HTML_GZ) problems.push(`${f}: ${gz(f)} B gzipped > ${MAX_HTML_GZ}`);
  const urls = [...html.matchAll(/ (?:href|src|srcset)="([^"]+)"/g)].map((m) => m[1]);
  for (const url of urls) {
    if (/^(https?:|mailto:|data:)/.test(url)) continue;
    const [path, hash] = url.split("#");
    const target = path === "" ? f : path.endsWith("/") ? `${path.slice(1)}index.html` : path.slice(1);
    if (!existsSync(join(DIST, target))) problems.push(`${f}: broken link ${url}`);
    else if (hash && !read(target).includes(`id="${hash}"`)) problems.push(`${f}: no such section ${url}`);
  }
}

for (const f of files.filter((f) => f.endsWith(".mp4"))) {
  const size = statSync(join(DIST, f)).size;
  const max = f.startsWith("_astro/stephen-day.") ? MAX_FILM : MAX_CLIP;
  if (size > max) problems.push(`${f}: ${size} B > ${max}`);
}

const js = files.filter((f) => f.endsWith(".js")).reduce((n, f) => n + gz(f), 0);
if (js > MAX_JS_GZ) problems.push(`scripts: ${js} B gzipped > ${MAX_JS_GZ}`);

const index = JSON.parse(read(".well-known/agent-skills/index.json")) as { skills: { url: string; digest: string }[] };
for (const s of index.skills) {
  const digest = `sha256:${createHash("sha256").update(readFileSync(join(DIST, s.url))).digest("hex")}`;
  if (digest !== s.digest) problems.push(`${s.url}: doesn't match its digest`);
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`${files.length} files, ${index.skills.length} skills, ${js} B of script (gzipped): links, digests and sizes are fine`);
