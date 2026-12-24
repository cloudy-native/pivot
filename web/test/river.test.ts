import { expect, test } from "bun:test";
import { aged, news, dollars, spent, byTask, duration, headline, lanes, quiet, segments, sentence, span, tags } from "../src/data/river";
import type { Change, HistoryItem, Wait } from "../src/data/types";

const at = (h: number) => new Date(Date.UTC(2026, 11, 22, h)).toISOString();
const change = (c: Partial<Change>): Change => ({
  id: "c", at: at(9), memberId: "m", via: "agent", agent: "Claude Code", sessionId: "s", kind: "task", action: "changed",
  projectId: "p", fromProjectId: null, issueId: "i", itemId: "i", key: "TIDE-1", title: "Pump", fields: [], ...c,
});
const to = (status: string, from: string | null = "doing") => [{ field: "status", from, to: status }];
const item = (x: Partial<HistoryItem>): HistoryItem => ({
  id: "s", type: "session", projectId: "p", memberId: "m", agent: "Claude Code", summary: "", state: "wrapped",
  startedAt: at(9), lastAt: at(10), total: x.changes?.length ?? 0, changes: [], ...x,
});
const wait = (since: number, until: number | null, projectId = "p"): Wait => ({
  key: "TIDE-1", title: "Pump", issueId: "i", projectId, since: at(since), until: until === null ? null : at(until),
});

test("a lane runs from its first item up to now, dashed while the project waits", () => {
  // Newest first: p at 12, q at 11, p at 9 (which asked at 9:30, answered at 11:30).
  const items = [item({ startedAt: at(12) }), item({ projectId: "q", startedAt: at(11) }), item({ startedAt: at(9) })];
  expect(lanes(items)).toEqual(["p", "q"]);
  const look = (waits: Wait[], more = false) =>
    segments(items, waits, more).map((r) => r.map((s) => `${s.lane} ${s.part}${s.waiting ? " waits" : ""}`));
  expect(look([])).toEqual([["p above", "p below", "q all"], ["p all", "q above"], ["p above"]]);
  const w = { ...wait(9, null), until: "2026-12-22T11:30:00.000Z", since: "2026-12-22T09:30:00.000Z" };
  expect(look([w])).toEqual([["p above", "p below", "q all"], ["p all", "q above"], ["p above waits"]]);
  // Still waiting: dashed all the way up, and only in its own lane.
  expect(look([wait(9, null)])[0]).toEqual(["p above waits", "p below waits", "q all"]);
  // Projects that are gone share one lane.
  expect(lanes(items, () => false)).toEqual([""]);
  // With older ones to load, no lane is known to begin here.
  expect(look([], true)[2]).toEqual(["p above", "p below", "q all"]);
});

test("a headline comes from the summary, else from what was done", () => {
  expect(headline(item({ summary: "**Sealed** the pump.\nThen more." }))).toBe("Sealed the pump.");
  expect(headline(item({ changes: [change({ fields: to("done") })] }))).toBe("Finished “Pump”");
  expect(headline(item({ state: "stopped", changes: [change({ kind: "log", title: "Tried red", task: "Pump" })] }))).toBe("Stopped while working on “Pump”");
  expect(headline(item({ type: "human", changes: [change({ fields: to("done") }), change({ issueId: "j", fields: to("done") })] }))).toBe("You finished 2 tasks");
  expect(headline(item({ type: "human", changes: [change({ kind: "project", action: "created", issueId: null, title: "Mast" })] }))).toBe("You created the project “Mast”");
  expect(headline(item({ type: "human", changes: [change({ fields: [] }), change({ issueId: "j" })] }))).toBe("You made 2 changes on 2 tasks");
});

test("tags say what finished, shipped, and waits", () => {
  const asked = change({ at: at(9), fields: to("needs_you") });
  const x = item({ changes: [change({ issueId: "j", fields: to("done") }), change({ kind: "artifact", action: "created", itemId: "a", title: "rc1" }), change({ kind: "artifact", action: "created", itemId: "b", title: "Notes" }), asked] });
  const text = (w: Wait[]) => tags(x, w, (id) => id === "a", Date.parse(at(14))).map((t) => t.text);
  expect(text([wait(9, null)])).toEqual(["1 finished", "Build: rc1", "Waits for you, 5 h: Pump"]);
  expect(text([wait(9, 11)]).at(-1)).toBe("Asked you: Pump");
  const answer = item({ type: "human", changes: [change({ at: at(11), fields: to("ready", "needs_you") })] });
  expect(tags(answer, [wait(9, 11)], () => false)).toEqual([{ tone: "", text: "Answered after 2 h" }]);
});

test("changes fold under their task, with the net status", () => {
  const t = byTask(item({ changes: [
    change({ fields: to("doing", "ready") }), change({ kind: "log", title: "Tried red", task: "Pump" }), change({ fields: to("done") }),
    change({ kind: "project", issueId: null, title: "Tide" }),
  ] }));
  expect(t.map((x) => [x.key, x.title, x.from, x.to, x.changes.length])).toEqual([["TIDE-1", "Pump", "Ready", "Done", 3], ["", "Not on a task", "", "", 1]]);
});

test("the sentence is made of counts, and each count is a filter", () => {
  const none = { since: at(0), changes: 0, finished: 0, builds: 0, waiting: 0, stopped: 0 };
  const say = (s: Partial<typeof none>, looked: string | null = "today at 09:00") => sentence({ ...none, ...s }, looked).map((p) => p.text).join("");
  expect(say({})).toBe("Since you last looked today at 09:00, nothing changed.");
  expect(say({ changes: 3, waiting: 1 }, null)).toBe("In the last 7 days, no task was finished. 1 thing waits for you.");
  expect(say({ changes: 9, finished: 4, builds: 1, waiting: 3, stopped: 1 })).toBe(
    "Since you last looked today at 09:00, 4 tasks finished and 1 build went out. 3 things wait for you and 1 session never wrapped up.",
  );
  expect(sentence({ ...none, finished: 1, builds: 2, waiting: 3, stopped: 4 }, null).flatMap((p) => p.kind ?? [])).toEqual(["finished", "builds", "waiting", "stopped"]);
});

test("times", () => {
  expect([35, 70, 120, 1600, 5000].map((m) => span(m * 60_000))).toEqual(["35 min", "1 h 10 min", "2 h", "26 h", "3 days"]);
  expect(duration(item({ state: "running" }), () => "", Date.parse(at(10)))).toBe("1 h so far");
  expect(duration(item({ state: "stopped" }), () => "10:00")).toBe("last heard from at 10:00");
  const day = (d: number) => item({ startedAt: new Date(Date.UTC(2026, 11, d, 12)).toISOString() });
  expect([quiet(day(22), day(21), "UTC"), quiet(day(22), day(18), "UTC")]).toEqual(["", "3 quiet days"]);
});

test("what sessions cost together, and how many said so", () => {
  expect(spent([{ costUsd: null }])).toBe("");
  expect(spent([{ costUsd: 1.5 }, { costUsd: 0.25 }])).toBe("$1.75");
  expect(spent([{ costUsd: 1.5 }, { costUsd: null }])).toBe("$1.50 (1 of 2 said what they cost)");
  expect(dollars(0.004)).toBe("under $0.01");
  expect(dollars(0)).toBe("$0.00");
});

test("a session that goes quiet for an hour has stopped, without asking the server", () => {
  const x = item({ state: "running", lastAt: at(10) });
  expect(aged(x, Date.parse(at(10.5))).state).toBe("running");
  expect(aged(x, Date.parse(at(12))).state).toBe("stopped");
  expect(aged(item({ lastAt: at(10) }), Date.parse(at(20))).state).toBe("wrapped");
});

test("news is what is new or went on, not older items that moved into the page", () => {
  const [a, b] = [item({ id: "a", startedAt: at(9), total: 1 }), item({ id: "b", startedAt: at(8), total: 1 })];
  const c = item({ id: "c", startedAt: at(11) });
  expect(news([a, b], [c, a, b])).toEqual({ added: ["c"], changed: [] });
  expect(news([a, b], [{ ...a, total: 2 }, { ...b, summary: "Done" }])).toEqual({ added: [], changed: ["a", "b"] });
  expect(news([a, b], [a, b, item({ id: "old", startedAt: at(2) })])).toEqual({ added: [], changed: [] });
});
