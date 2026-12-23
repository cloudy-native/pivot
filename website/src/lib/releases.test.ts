import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseReleases, releases } from "./releases";

test("the newest release is the current version", () => {
  expect(releases()[0].version).toBe(readFileSync(join(process.cwd(), "../VERSION"), "utf8").trim());
});

test("notes keep plain formatting and web links, and nothing else", () => {
  const [r] = parseReleases('# T\n\n## 1.0.0 (2026-01-01)\n\n- Use `x` <script src="//e"></script>\n- [a](https://a.b) [b](javascript:alert)\n');
  expect(r.notes[0]).toBe('Use <code>x</code> &lt;script src=&quot;//e&quot;&gt;&lt;/script&gt;');
  expect(r.notes[1]).toBe('<a href="https://a.b">a</a> b');
});

test("a malformed heading fails the build", () => {
  expect(() => parseReleases("## Unreleased\n- x")).toThrow("expected");
});
