import { expect, test } from "bun:test";
import { costTable } from "../src/data/costs";

const page = {
  weeks: ["2026-12-21", "2026-12-14"],
  costs: [
    { projectId: "a", week: "2026-12-21", usd: 1.5, said: 1, sessions: 3 },
    { projectId: "a", week: "2026-12-14", usd: null, said: 0, sessions: 2 },
    { projectId: "b", week: "2026-12-14", usd: 4, said: 2, sessions: 2 },
    { projectId: null, week: "2026-12-21", usd: null, said: 0, sessions: 1 },
    { projectId: "gone", week: "2026-12-21", usd: 0.25, said: 1, sessions: 1 },
  ],
};

test("a row for each project, the dearest first; what has no project shares one", () => {
  const { rows } = costTable(page, (id) => id !== "gone");
  expect(rows.map((r) => [r.projectId, r.total.usd, r.total.said, r.total.sessions])).toEqual([
    ["b", 4, 2, 2],
    ["a", 1.5, 1, 5],
    ["", 0.25, 1, 2],
  ]);
});

test("a week nobody reported is unknown, not free, and the sums add up", () => {
  const { rows, sum } = costTable(page);
  expect(rows.find((r) => r.projectId === "a")!.weeks[1]).toEqual({ usd: null, said: 0, sessions: 2 });
  expect(rows.find((r) => r.projectId === "b")!.weeks[0]).toEqual({ usd: null, said: 0, sessions: 0 });
  expect(sum.weeks.map((w) => w.usd)).toEqual([1.75, 4]);
  expect(sum.total).toEqual({ usd: 5.75, said: 4, sessions: 9 });
});
