import { describe, expect, test } from "bun:test";
import { allowedTypes } from "../src/data/hierarchy";
import type { Issue, IssueType } from "../src/data/types";

const mk = (id: string, type: IssueType, parentId: string | null = null): Issue => ({
  id, projectId: "p", key: id.toUpperCase(), type, summary: id, description: "", status: "todo", priority: "medium",
  assigneeId: null, reporterId: "u", parentId, sprintId: null, points: null, labels: [], rank: 0,
  createdAt: "", updatedAt: "",
});

function db(...xs: Issue[]) {
  return Object.fromEntries(xs.map((x) => [x.id, x]));
}

describe("allowedTypes", () => {
  const e = mk("e", "epic");
  const s = mk("s", "story", "e");
  const t = mk("t", "task", "s");
  const b = mk("b", "bug", "s");
  const issues = db(e, s, t, b);
  const sorted = (xs: IssueType[]) => [...xs].sort();

  test("task or bug under a story: task <-> bug only", () => {
    expect(sorted(allowedTypes(t, issues))).toEqual(["bug", "task"]);
    expect(sorted(allowedTypes(b, issues))).toEqual(["bug", "task"]);
  });
  test("story under an epic with children stays a story", () => {
    expect(allowedTypes(s, issues)).toEqual(["story"]);
  });
  test("story under an epic with no children stays a story", () => {
    const s2 = mk("s2", "story", "e");
    expect(allowedTypes(s2, db(e, s2))).toEqual(["story"]);
  });
  test("epic with stories stays an epic", () => {
    expect(allowedTypes(e, issues)).toEqual(["epic"]);
  });
  test("orphan with no children may be any type", () => {
    const o = mk("o", "task");
    expect(sorted(allowedTypes(o, db(o)))).toEqual(["bug", "epic", "story", "task"]);
  });
});
