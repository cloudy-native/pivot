import { expect, test } from "bun:test";
import { assetsIn, newerBuild } from "../src/data/build";

const page = (js: string) => `<head><link rel="icon" href="/favicon.svg" /><script type="module" crossorigin src="/assets/${js}.js"></script>
  <link rel="stylesheet" crossorigin href="/assets/index-B0b23TT-.css"></head>`;

test("a page that asks for files this tab doesn't have is a newer build", () => {
  // The tab also loaded pieces of its own since.
  const mine = new Set([...assetsIn(page("index-old")), "/assets/Workspace-x.js"]);
  expect(newerBuild(page("index-old"), mine)).toBe(null);
  expect(newerBuild(page("index-new"), mine)).toBe("/assets/index-B0b23TT-.css,/assets/index-new.js");
});

test("another page, such as a Wi-Fi sign-in, isn't a build", () => {
  expect(newerBuild("<h1>Welcome to the airport</h1>", new Set(["/assets/a.js"]))).toBe(null);
});
