import { expect, test } from "bun:test";
import { groupLanes, lane } from "../src/data/board";
import { FLOW, type Issue, type Status } from "../src/data/types";

const t = (id: string, trackId: string | null, status: Status = "ready", updatedAt = "2026-12-01") => ({ id, trackId, status, updatedAt }) as Issue;
const groups = [
  { id: "a", name: "Plugin" },
  { id: "b", name: "Website" },
];
const track = (i: Issue) => i.trackId;

test("without a filter every group has a lane, to drop a card in", () => {
  const lanes = groupLanes(groups, [t("1", "a")], track, "No track", false);
  expect(lanes.map((l) => [l.key, l.name])).toEqual([["a", "Plugin"], ["b", "Website"], ["", "No track"]]);
});

test("with a filter on, only lanes with a match are left, done ones included", () => {
  expect(groupLanes(groups, [t("1", "b", "done")], track, "No track", true).map((l) => l.key)).toEqual(["b"]);
  expect(groupLanes(groups, [t("1", null)], track, "No track", true).map((l) => l.key)).toEqual([""]);
  expect(groupLanes(groups, [], track, "No track", true)).toEqual([]);
});

test("a task whose group has no lane is left out, not put under none", () => {
  const lanes = groupLanes(groups, [t("1", "finished", "done")], track, "No track", false);
  expect(lanes.flatMap((l) => FLOW.flatMap((s) => l.cells[s]))).toEqual([]);
});

test("done is newest first, and only the latest 15", () => {
  const many = Array.from({ length: 20 }, (_, n) => t(String(n), null, "done", `2026-12-${String(n + 1).padStart(2, "0")}`));
  const done = lane("*", "", many).cells.done;
  expect(done).toHaveLength(15);
  expect(done[0].id).toBe("19");
});
