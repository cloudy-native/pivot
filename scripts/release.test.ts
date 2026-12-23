import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addRelease, latestNotes, nextVersion, pullNotes, pullNumbers } from "./release";

test("finds merged pull requests, merge commits and squashes, oldest first", () => {
  const log = "Merge pull request #9 from o/b\nAdd x\nTidy up (#8)\nMerge branch 'main' into b\nFix #3 for good\nMerge pull request #7 from o/a";
  expect(pullNumbers(log)).toEqual([7, 8, 9]);
});

describe("notes from a pull request", () => {
  const notes = (body: string | null) => pullNotes({ title: "Add a thing (PIVO-1, PIVO-2)", body });
  test("are the bullets in its section", () => {
    expect(notes("Intro\r\n\r\n## Release notes\r\n<!-- hint -->\r\n- One,\r\n  wrapped\r\n* Two\r\n\r\n## Checked\r\n- no")).toEqual(["One, wrapped", "Two"]);
    expect(notes("## Release notes\n- One\n\n---\n_Generated_")).toEqual(["One"]);
  });
  test("can be none", () => {
    expect(notes("## Release notes\n\nNone\n")).toEqual([]);
    expect(notes("## Release notes\n- None.")).toEqual([]);
    expect(notes("## Release notes\nNone. Only tests.")).toEqual([]);
  });
  test("fall back to the title, without task keys", () => {
    expect(notes(null)).toEqual(["Add a thing"]);
    expect(notes("## Release notes\n<!-- not filled in -->\n## Checked")).toEqual(["Add a thing"]);
  });
});

test("only fixes make a patch; a major is asked for", () => {
  expect(nextVersion("1.2.3", ["Fix a", "Fixed b"])).toBe("1.2.4");
  expect(nextVersion("1.2.3", ["Fix a", "Add b"])).toBe("1.3.0");
  expect(nextVersion("1.2.3", ["Fix a"], "major")).toBe("2.0.0");
});

test("a release goes on top of the real changelog", () => {
  const before = readFileSync(join(import.meta.dir, "../CHANGELOG.md"), "utf8");
  const after = addRelease(before, "99.0.0", "2027-01-01", ["One", "Two"]);
  expect(latestNotes(after)).toBe("- One\n- Two");
  expect(after.replace("## 99.0.0 (2027-01-01)\n\n- One\n- Two\n\n", "")).toBe(before);
});
