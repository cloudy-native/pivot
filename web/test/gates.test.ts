import { describe, expect, test } from "bun:test";
import { gateSaid, gateWords, lines, nextGate, type Gate } from "../src/data/gates";
import { blockersByTask } from "../src/data/rules";
import type { Build, Issue, Status } from "../src/data/types";

const task = (id: string, status: Status = "ready", evidence: (string | null)[] = []) =>
  ({ id, key: id.toUpperCase(), status, doneWhen: evidence.map((e, n) => ({ text: `check ${n + 1}`, evidence: e })) }) as Issue;
const blockers = blockersByTask([{ from: "a", to: "c" }, { from: "b", to: "c" }, { from: "gone", to: "c" }]);
const none = { blockers: blockersByTask(undefined), issues: {}, builds: {} };
const gate = (c: Issue, a: Status, b: Status) => nextGate(c, { blockers, issues: { a: task("a", a), b: task("b", b), c }, builds: {} });

describe("the gate a task is at", () => {
  test("it can't start while a task it waits for is open; a deleted one doesn't count", () => {
    expect(gate(task("c"), "done", "doing")).toEqual({ to: "start", items: [{ name: "A", state: "in" }, { name: "B", state: "now" }] });
    expect(gate(task("c"), "needs_you", "later")!.items.map((x) => x.state)).toEqual(["you", "not"]);
    expect(gate(task("c", "doing", [null]), "done", "verify")!.to).toBe("start");
  });
  test("a dropped task is out of the way too", () => {
    expect(gateWords(gate(task("c"), "done", "dropped")!)).toEqual({ text: "Can start" });
  });
  test("once it started, its own checks are next", () => {
    expect(gate(task("c", "doing", ["CI run", " "]), "done", "done")).toEqual({ to: "close", items: [{ name: "check 1", state: "in" }, { name: "check 2", state: "not" }] });
    expect(nextGate(task("x", "ready", [null]), none)!.to).toBe("close");
  });
  test("a build holds it too, and says so first when it failed", () => {
    const build = (state: Build["state"], workflow = "release.yml") => ({ name: "release.yml on v1.4", workflow, state }) as Build;
    const at = (c: Issue, ...b: Build[]) => nextGate(c, { ...none, builds: { c: b } });
    expect(gateWords(at(task("c", "needs_you", [null]), build("running"), build("failed"))!)).toEqual({ text: "release.yml failed +1", tone: "failed" });
    expect(at(task("c"), build("unseen"), build("waiting"), build("passed"))!.items.map((x) => x.state)).toEqual(["not", "not", "in"]);
    expect(gateWords(at(task("c"), build("waiting", ""))!)).toEqual({ text: "release.yml on v1.4" });
    expect(at(task("c", "doing", [null]), build("passed"))!.to).toBe("close");
  });
  test("nothing to wait for, or closed: no gate", () => {
    expect(nextGate(task("x", "doing"), none)).toBe(null);
    expect(gate(task("c", "done", [null]), "ready", "ready")).toBe(null);
  });
});

describe("what a gate says", () => {
  const start = (...s: Gate["items"][number]["state"][]): Gate => ({ to: "start", items: s.map((state, n) => ({ name: `T-${n + 1}`, state })) });
  test("what waits for you is named first, then what is under way", () => {
    expect(gateWords(start("not", "now", "you"))).toEqual({ text: "T-3 needs you +2", tone: "you" });
    expect(gateWords(start("not", "now", "in"))).toEqual({ text: "T-2 +1" });
    expect(gateWords({ to: "close", items: start("in", "not").items })).toEqual({ text: "1 left" });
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
