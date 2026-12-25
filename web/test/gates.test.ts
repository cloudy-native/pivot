import { describe, expect, test } from "bun:test";
import { gateSaid, gateWords, lines, nextGate, type Gate } from "../src/data/gates";
import { blockersByTask } from "../src/data/rules";
import type { Issue, Status } from "../src/data/types";

const task = (id: string, status: Status = "ready", evidence: (string | null)[] = []) =>
  ({ id, key: id.toUpperCase(), status, doneWhen: evidence.map((e, n) => ({ text: `check ${n + 1}`, evidence: e })) }) as Issue;
const blockers = blockersByTask([{ from: "a", to: "c" }, { from: "b", to: "c" }, { from: "gone", to: "c" }]);
const gate = (c: Issue, a: Status, b: Status) => nextGate(c, blockers, { a: task("a", a), b: task("b", b), c });

describe("the gate a task is at", () => {
  test("it can't start while a task it waits for is open; a deleted one doesn't count", () => {
    expect(gate(task("c"), "done", "doing")).toEqual({ to: "start", items: [{ name: "A", state: "in" }, { name: "B", state: "now" }] });
    expect(gate(task("c"), "needs_you", "later")!.items.map((x) => x.state)).toEqual(["you", "not"]);
    expect(gate(task("c", "doing", [null]), "done", "verify")!.to).toBe("start");
  });
  test("a dropped task is out of the way too", () => {
    expect(gateWords(gate(task("c"), "done", "dropped")!)).toEqual({ text: "Can start", you: false });
  });
  test("once it started, its own checks are next", () => {
    expect(gate(task("c", "doing", ["CI run", " "]), "done", "done")).toEqual({ to: "close", items: [{ name: "check 1", state: "in" }, { name: "check 2", state: "not" }] });
    expect(nextGate(task("x", "ready", [null]), {}, {})!.to).toBe("close");
  });
  test("nothing to wait for, or closed: no gate", () => {
    expect(nextGate(task("x", "doing"), blockersByTask(undefined), {})).toBe(null);
    expect(gate(task("c", "done", [null]), "ready", "ready")).toBe(null);
  });
});

describe("what a gate says", () => {
  const start = (...s: Gate["items"][number]["state"][]): Gate => ({ to: "start", items: s.map((state, n) => ({ name: `T-${n + 1}`, state })) });
  test("what waits for you is named first, then what is under way", () => {
    expect(gateWords(start("not", "now", "you"))).toEqual({ text: "T-3 needs you +2", you: true });
    expect(gateWords(start("not", "now", "in"))).toEqual({ text: "T-2 +1", you: false });
    expect(gateWords({ to: "close", items: start("in", "not").items })).toEqual({ text: "1 left", you: false });
  });
  test("the tooltip has all of it", () => {
    expect(gateSaid(start("in", "you"))).toBe("Before it can start: T-1 (in), T-2 (needs you)");
  });
  test("past four, what is in shares a line and what is in the way comes first", () => {
    expect(lines(start("not", "in", "now", "in"))).toEqual(["not", "in", "now", "in"]);
    expect(lines(start("in", "in", "not", "in", "not", "now", "not", "you"))).toEqual(["in", "you", "now", "not"]);
    expect(lines(start("not", "not", "not", "not", "now"))).toEqual(["now", "not", "not", "not"]);
    expect(lines(start("in", "in", "in", "in", "in"))).toEqual(["in"]);
  });
});
