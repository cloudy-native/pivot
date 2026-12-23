import { expect, test } from "bun:test";
import { choices, isFiltering, matches, NO_FILTER } from "../src/data/filter";
import { seed } from "../src/data/seed";
import type { Issue, Milestone } from "../src/data/types";

const base = seed().issues[0];
const task = (over: Partial<Issue>): Issue => ({ ...base, status: "doing", priority: "high", labels: [], milestoneId: null, ...over });
const ms = (id: string, name: string): Milestone => ({ id, projectId: "p", name, due: null, state: "open" });
const milestones = { a: ms("a", "2.0"), b: ms("b", "Beta"), c: ms("c", "beta") };

test("no filter shows everything; each part narrows it", () => {
  const t = task({ labels: ["Windows"], milestoneId: "a" });
  expect(isFiltering(NO_FILTER)).toBe(false);
  expect(matches(t, NO_FILTER, milestones)).toBe(true);
  expect(matches(t, { status: "doing", priority: "high", milestone: "2.0", label: "windows" }, milestones)).toBe(true);
  for (const other of [{ status: "ready" }, { priority: "low" }, { milestone: "Beta" }, { label: "mac" }] as const)
    expect(matches(t, { ...NO_FILTER, ...other }, milestones)).toBe(false);
});

test("open leaves out done and dropped", () => {
  const f = { ...NO_FILTER, status: "open" as const };
  expect((["later", "ready", "doing", "needs_you", "verify", "done", "dropped"] as const).filter((status) => matches(task({ status }), f, milestones))).toEqual([
    "later", "ready", "doing", "needs_you", "verify",
  ]);
});

test("a milestone or label is offered once, whatever its case, and stays while chosen", () => {
  const list = [task({ milestoneId: "b", labels: ["Mac", "ui"] }), task({ milestoneId: "c", labels: ["mac"] }), task({})];
  const c = choices(list, { ...NO_FILTER, label: "gone" }, milestones);
  expect(c.milestones).toHaveLength(1);
  expect(c.labels.map((l) => l.toLowerCase())).toEqual(["gone", "mac", "ui"]);
});
