import { describe, expect, test } from "bun:test";
import { importIssues, soleProject } from "../src/data/importApi";

const din = { jiraKey: "DIN", name: "Dinsor", pivotKey: "DIN", pivotId: "p1", existing: false, issues: 3 };

describe("where a finished import points", () => {
  test("one Jira project without epics: that project", () => {
    expect(soleProject({ projects: [din], kinds: { task: 3 } })).toEqual({ id: "p1", key: "DIN" });
  });

  test("its key after a rename in the preview", () => {
    const rekey = [{ id: "p1", name: "Dinsor", key: "HOME", was: "DIN", new: true, tasks: 3, renamed: 3, samples: [] }];
    expect(soleProject({ projects: [din], kinds: { task: 3 }, rekey })).toEqual({ id: "p1", key: "HOME" });
  });

  test("epics became projects: no single one", () => {
    expect(soleProject({ projects: [din], kinds: { epic: 1, task: 2 } })).toBeUndefined();
  });

  test("several Jira projects: no single one", () => {
    expect(soleProject({ projects: [din, { ...din, pivotId: "p2" }], kinds: { task: 6 } })).toBeUndefined();
  });
});

describe("Import from GitHub or Linear", () => {
  const source = { tracker: "github" as const, token: "", from: "me/app", closed: false };
  const project = { id: "p", key: "APP", name: "app" };
  test("asks for every page and adds them up", async () => {
    const asked: (string | null)[] = [];
    const seen: number[] = [];
    const page = async (_: unknown, after: string | null) => {
      asked.push(after);
      return after ? { project: null, found: 0, added: 0, next: null } : { project, found: 100, added: 90, next: "2" };
    };
    expect(await importIssues({ page }, source, (p) => seen.push(p.added))).toEqual({ project, found: 100, added: 90, next: null });
    expect(asked).toEqual([null, "2"]);
    expect(seen).toEqual([90, 90]);
  });
  test("stops if the same page comes again", async () => {
    const page = async () => ({ project, found: 1, added: 0, next: "2" });
    expect(importIssues({ page }, source, () => {})).rejects.toThrow("same page");
  });
});
