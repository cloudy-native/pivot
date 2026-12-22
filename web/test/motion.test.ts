import { expect, test } from "bun:test";
import { changedTasks } from "../src/app/motion";
import { seed } from "../src/data/seed";
import type { DayPlan } from "../src/data/types";

const s = seed();
const [a, b, c] = s.issues;
const plan = (...ids: string[]): DayPlan => ({ day: "2026-12-22", items: ids.map((issueId) => ({ issueId, slot: "must" })) }) as never;
const state = (issues: typeof s.issues, p: DayPlan | null = null) => ({ issues: Object.fromEntries(issues.map((i) => [i.id, i])), plan: p });

test("a new task splashes; one with a new status, track or place whooshes; an edit does neither", () => {
  const old = state([a, b]);
  expect(changedTasks(old, state([a, b, c]))).toEqual({ added: [c.id], moved: [] });
  expect(changedTasks(old, state([{ ...a, status: "doing" }, b]))).toEqual({ added: [], moved: [a.id] });
  expect(changedTasks(old, state([a, { ...b, trackId: "other" }]))).toEqual({ added: [], moved: [b.id] });
  expect(changedTasks(old, state([{ ...a, summary: "Renamed", rank: 1 }, b]))).toEqual({ added: [], moved: [] });
  expect(changedTasks(old, state([a]))).toEqual({ added: [], moved: [] });
});

test("going on or off Today is a move", () => {
  expect(changedTasks(state([a, b]), state([a, b], plan(a.id))).moved).toEqual([a.id]);
  expect(changedTasks(state([a, b], plan(a.id)), state([a, b], plan(a.id))).moved).toEqual([]);
});
