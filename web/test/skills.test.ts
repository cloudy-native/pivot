import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { SKILLS_BASE, skillFiles } from "../skillsPlugin";

describe("published skills", () => {
  const files = skillFiles();
  const index = JSON.parse(files.get(`${SKILLS_BASE}/index.json`)!);

  test("lists every skill in the repo", () => {
    const folders = readdirSync(new URL("../../skills", import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory());
    expect(index.skills.map((s: { name: string }) => s.name)).toEqual(folders.map((d) => d.name).sort());
  });

  test("each entry points at a file with the digest it promises", () => {
    for (const s of index.skills) {
      const body = files.get(s.url.slice(1));
      expect(body).toBeDefined();
      expect(s.digest).toBe(`sha256:${createHash("sha256").update(body!).digest("hex")}`);
      expect(s.description.length).toBeLessThanOrEqual(1024);
    }
  });
});
