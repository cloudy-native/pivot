import { describe, expect, test } from "bun:test";
import { soleProject } from "../src/data/importApi";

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
