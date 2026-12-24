import { expect, test } from "bun:test";
import { type Node, parseMarkdown } from "../src/data/markdown";

/** As HTML, to read the tree in a test. */
const show = (ns: Node[]): string =>
  ns.map((n) => (typeof n === "string" ? n.replace(/</g, "‹") : `<${n.tag}${n.href ? ` ${n.href}` : ""}${n.start ? ` ${n.start}` : ""}>${show(n.kids)}</${n.tag}>`)).join("");
const md = (s: string) => show(parseMarkdown(s));

test("what agents write in logs", () => {
  expect(md("**Did** ran `a<b`\n**Next** _merge_")).toBe("<p><strong>Did</strong> ran <code>a‹b</code><br></br><strong>Next</strong> <em>merge</em></p>");
  expect(md("3. one\n4. [x] two\n   - deep")).toBe("<ol 3><li>one</li><li>☑ two<ul><li>deep</li></ul></li></ol>");
  expect(md("# Title\n\n```sh\nrm <x>\n```")).toBe("<h4>Title</h4><pre>rm ‹x></pre>");
  expect(md("| a | b |\n|---|---|\n| 1 | **2** |")).toBe("<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td><strong>2</strong></td></tr></table>");
  expect(md("")).toBe("");
});

test("links lead only to web and mail addresses", () => {
  expect(md("[PR](https://x.example/1) https://y.example")).toBe("<p><a https://x.example/1>PR</a> <a https://y.example>https://y.example</a></p>");
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "/t/A-1"]) expect(md(`[x](${bad})`)).toBe("<p>x</p>");
  expect(md("<javascript:alert(1)>")).not.toContain("<a");
});

test("an image is a link, so nothing is fetched", () => {
  expect(md("![shot](https://x.example/a.png)")).toBe("<p><a https://x.example/a.png>shot</a></p>");
});

test("HTML stays text", () => {
  expect(md("hi <img src=x onerror=alert(1)> <b>x</b>")).toBe("<p>hi ‹img src=x onerror=alert(1)> ‹b>x‹/b></p>");
  expect(md("<script>alert(1)</script>")).toBe("<p>‹script>alert(1)‹/script></p>");
  expect(md("Tom &amp; &lt;b&gt;")).toBe("<p>Tom & ‹b></p>");
});
