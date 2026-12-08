// Fails the build if the site stops being tiny: no JS files, no external
// scripts, and each page's HTML (with its inlined CSS) under 10 KB gzipped.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const DIST = new URL("../dist/", import.meta.url).pathname;
const MAX_HTML_GZ = 10 * 1024;
const files = (d: string): string[] =>
  readdirSync(d).flatMap((f: string) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));

const problems: string[] = [];
for (const f of files(DIST)) {
  const rel = f.slice(DIST.length);
  if (/\.m?js$/.test(f)) problems.push(`${rel}: JavaScript file in output`);
  if (!f.endsWith(".html")) continue;
  const html = readFileSync(f);
  const gz = gzipSync(html, { level: 9 }).length;
  if (/<script(?![^>]*type="speculationrules")/.test(html.toString())) problems.push(`${rel}: <script> in page`);
  if (gz > MAX_HTML_GZ) problems.push(`${rel}: ${gz} B gzipped > ${MAX_HTML_GZ}`);
  console.log(`${rel.padEnd(22)} ${String(html.length).padStart(6)} B  ${String(gz).padStart(5)} B gz`);
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
