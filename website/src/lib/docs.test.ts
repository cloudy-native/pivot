import { describe, expect, test } from "bun:test";
import { siteLink, slug } from "./docs";

describe("docs links", () => {
  test("go to the matching page, or to the repo for anything else", () => {
    expect(siteLink("agents.md#connect-an-agent")).toBe("/docs/agents/#connect-an-agent");
    expect(siteLink("../skills")).toBe("/skills/");
    expect(siteLink("../CHANGELOG.md")).toBe("/releases/");
    expect(siteLink("../README.md#commands")).toEndWith("/blob/main/README.md#commands");
    expect(siteLink("https://bun.sh")).toBe("https://bun.sh");
  });
  test("work from the blog folder too", () => {
    expect(siteLink("../docs/install.md", "blog")).toBe("/docs/install/");
    expect(siteLink("../LICENSE", "blog")).toEndWith("/blob/main/LICENSE");
  });
  test("fail the build when the file is gone", () => {
    expect(() => siteLink("nope.md")).toThrow("missing file");
  });
  test("section ids follow GitHub's rule", () => {
    expect(slug("claude.ai (web, mobile, Claude Desktop)")).toBe("claudeai-web-mobile-claude-desktop");
  });
});
