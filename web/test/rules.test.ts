import { describe, expect, test } from "bun:test";
import { applyIssue, applyStage, needsYouByPlace, projectKey, pulse, refKind, todayIn } from "../src/data/rules";
import { seed } from "../src/data/seed";
import type { Issue, Project } from "../src/data/types";

const s = seed();
const task = (over: Partial<Issue> = {}): Issue => ({ ...s.issues.find((i) => i.status === "ready")!, ...over });
const project = (over: Partial<Project> = {}): Project => ({ ...s.projects[0], ...over });

describe("Done-when gate", () => {
  test("done needs evidence on every check", () => {
    const t = task({ doneWhen: [{ text: "loads in Reaper", evidence: null }] });
    const r = applyIssue(t, { status: "done" });
    expect("error" in r && r.error).toContain("1 Done-when check(s)");
  });
  test("evidence or a resolution lets it close", () => {
    const t = task({ doneWhen: [{ text: "loads in Reaper", evidence: null }] });
    expect("next" in applyIssue(t, { status: "done", doneWhen: [{ text: "loads in Reaper", evidence: "screenshot" }] })).toBe(true);
    expect("next" in applyIssue(t, { status: "done", resolution: "Reaper dropped Windows support" })).toBe(true);
  });
  test("dropping needs a reason or a successor", () => {
    expect("error" in applyIssue(task(), { status: "dropped" })).toBe(true);
    expect("next" in applyIssue(task(), { status: "dropped", supersededBy: "i2" })).toBe(true);
  });
  test("old status names map to the new flow, and where clears off needs_you", () => {
    const r = applyIssue(task({ status: "needs_you", needsWhere: "Mac" }), { status: "in_progress" as never });
    expect("next" in r && r.next.status).toBe("doing");
    expect("next" in r && r.next.needsWhere).toBe(null);
  });
});

describe("stages", () => {
  test("abandoning needs a note; pausing a wake date or condition", () => {
    expect("error" in applyStage(project(), { stage: "abandoned" })).toBe(true);
    expect("next" in applyStage(project(), { stage: "abandoned", stageNote: "a better tool exists" })).toBe(true);
    expect("error" in applyStage(project(), { stage: "paused" })).toBe(true);
    expect("next" in applyStage(project(), { stage: "paused", wakeOn: "2027-01-10" })).toBe(true);
  });
  test("leaving paused clears the wake date", () => {
    const r = applyStage(project({ stage: "paused", wakeOn: "2027-01-10" }), { stage: "building" });
    expect("next" in r && r.next.wakeOn).toBe(null);
  });
});

describe("home pulse", () => {
  test("flags projects idle past their own window and recommends", () => {
    const today = new Date().toISOString().slice(0, 10);
    const h = pulse(s, today);
    const book = h.alive.find((a) => a.project.key === "BOOK")!;
    expect(book.stale).toBe(true);
    expect(h.recommendations.some((r) => r.projectId === book.project.id)).toBe(true);
    const tide = h.alive.find((a) => a.project.key === "TIDE")!;
    expect(tide.stale).toBe(false);
    expect(tide.nextMilestone?.name).toBe("2.0.0");
    expect(h.alive.some((a) => a.project.stage === "spark" || a.project.stage === "paused")).toBe(false);
  });
  test("needs-you groups by place, Anywhere last", () => {
    const groups = needsYouByPlace(s.issues);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.at(-1)![0] === "Anywhere" || !groups.some(([w]) => w === "Anywhere")).toBe(true);
  });
});

test("helpers", () => {
  expect(refKind("https://github.com/a/b/pull/12")).toBe("pr");
  expect(refKind("https://github.com/a/b/commit/abc1234")).toBe("commit");
  expect(projectKey("Tidepool synth", ["TS"])).toBe("TS2");
  expect(projectKey("Podcast", [])).toBe("PODCA");
  expect(todayIn("Asia/Bangkok", new Date("2026-12-21T20:00:00Z"))).toBe("2026-12-22");
});
