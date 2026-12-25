import { describe, expect, test } from "bun:test";
import { reachedNote, blockersByTask, buildsByTask, isRun, groupCommands, openBlockers, openMilestones, progress, comingUp, milestoneAdvice, applyIssue, applyStage, liveIssues, needsYouByPlace, prName, projectKey, projectShort, pulse, readyToClose, refKind, todayIn, unmetChecks, webUrl, withBadges, inkOn, startSteps, answerNote, stuckTasks } from "../src/data/rules";
import { seed } from "../src/data/seed";
import type { Build, Issue, Milestone, Project } from "../src/data/types";

const s = seed();
const task = (over: Partial<Issue> = {}): Issue => ({ ...s.issues.find((i) => i.status === "ready")!, ...over });
const project = (over: Partial<Project> = {}): Project => ({ ...s.projects[0], ...over });

describe("Done-when checks", () => {
  test("closing with unmet checks is allowed; unmetChecks lists them for the warning", () => {
    const t = task({ doneWhen: [{ text: "loads in Reaper", evidence: null }, { text: "signed", evidence: "notarized" }] });
    expect("next" in applyIssue(t, { status: "done" })).toBe(true);
    expect(unmetChecks(t).map((c) => c.text)).toEqual(["loads in Reaper"]);
  });
  test("a task is ready to close once every check has evidence", () => {
    const met = { text: "signed", evidence: "notarized" };
    expect(readyToClose(task({ status: "verify", doneWhen: [met] }))).toBe(true);
    expect(readyToClose(task({ status: "verify", doneWhen: [met, { text: "loads in Reaper", evidence: " " }] }))).toBe(false);
    expect(readyToClose(task({ status: "verify", doneWhen: [] }))).toBe(false);
    expect(readyToClose(task({ status: "done", doneWhen: [met] }))).toBe(false);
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
  test("tasks of paused, abandoned and retired projects don't need you", () => {
    for (const stage of ["paused", "abandoned", "retired"] as const) {
      const t = task({ status: "needs_you", projectId: "gone" });
      const live = task({ status: "needs_you", projectId: "live" });
      const ps = [project({ id: "gone", stage }), project({ id: "live", stage: "building" })];
      expect(liveIssues([t, live], ps)).toEqual([live]);
    }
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

describe("Project badges", () => {
  test("initials, then first letters, then the key, skipping taken ones", () => {
    expect(projectShort("Lucid Harmony", "LUCI", [])).toBe("LH");
    expect(projectShort("LucidHarmony", "LUCI", [])).toBe("LU");
    expect(projectShort("LucidHarmony", "LUCI", ["LU"])).toBe("LC");
    expect(projectShort("Lucid Harmony", "LUCI", ["LH", "LU"])).toBe("LC");
    expect(projectShort("42", "PX", [])).toBe("PX");
  });
  test("older projects get unique badges and colours, oldest first", () => {
    const ps = withBadges(s.projects.map((p) => ({ ...p, short: "", color: "" })));
    const shorts = ps.map((p) => p.short);
    expect(new Set(shorts).size).toBe(shorts.length);
    expect(ps.every((p) => /^[A-Z][A-Z0-9]$/.test(p.short) && /^#[0-9a-f]{6}$/.test(p.color))).toBe(true);
  });
  test("ink is dark on light badges and white on dark ones", () => {
    expect(inkOn("#ffe066")).toBe("#111318");
    expect(inkOn("#3b5bdb")).toBe("#fff");
  });
});

test("a pasted link gets https:// when it's missing; anything else is refused", () => {
  expect(webUrl(" github.com/o/r/pull/1 ")).toBe("https://github.com/o/r/pull/1");
  expect(webUrl("example.com")).toBe("https://example.com");
  expect(webUrl("example.com:8080?x=1")).toBe("https://example.com:8080?x=1");
  expect(webUrl("http://localhost:5199/a")).toBe("http://localhost:5199/a");
  for (const bad of ["", "BOOK-12", "fix the thing. later", "example.com is down", "javascript:alert(1)", "/tmp/a.txt", "https://", "1.5"]) expect(webUrl(bad)).toBe(null);
});

describe("Get started", () => {
  test("demo projects don't count as your own", () => {
    expect(startSteps({ tokens: [], me: s.users[0], projects: s.projects })).toEqual({ agent: false, project: false, style: false });
  });
  test("a token counts once an agent has used it", () => {
    const steps = (lastUsedAt: string | null) => startSteps({ tokens: [{ lastUsedAt }], projects: [{ demo: false }], me: { persona: null, priorities: "", workStyle: "Solo" } });
    expect(steps(null)).toEqual({ agent: false, project: true, style: true });
    expect(steps("2026-12-22T00:00:00Z").agent).toBe(true);
  });
});

describe("Steps for you", () => {
  const asked = s.issues.find((i) => i.needsChoices.length)!;
  test("an answer sends the task back to Ready, and undo asks again", () => {
    const answered = { step: asked.needsStep, answer: asked.needsChoices[0], at: "2026-12-23T00:00:00Z" };
    const r = applyIssue(asked, { status: "ready", answered }) as { next: typeof asked };
    expect(r.next).toMatchObject({ status: "ready", needsWhere: null, needsStep: "", needsChoices: [], answered });
    const { status, needsWhere, needsStep, needsChoices } = asked;
    const back = applyIssue(r.next, { status, needsWhere, needsStep, needsChoices, answered: null }) as { next: typeof asked };
    expect(back.next).toEqual(asked);
    // The agent has it once work starts.
    expect((applyIssue(r.next, { status: "doing" }) as { next: typeof asked }).next.answered).toBe(null);
  });
  test("the note says what was asked", () => {
    expect(answerNote({ step: "Which?", answer: "This" })).toBe("**Answered** This\n**Step** Which?");
    expect(answerNote({ step: "", answer: "Done" })).toBe("**Answered** Done");
  });
});

test("Doing tasks quiet for 3 days are stuck, quietest first", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const at = (status: "doing" | "ready", days: number) => ({ ...s.issues[0], status, updatedAt: new Date(now - days * 86400e3).toISOString() });
  expect(stuckTasks([at("doing", 2.9), at("doing", 3), at("ready", 9), at("doing", 8)], now).map((x) => x.days)).toEqual([8, 3]);
});

test("pull requests go by repository and number", () => {
  expect(prName("https://github.com/me/app/pull/12/files")).toBe("app #12");
  expect(prName("https://github.com/me/app/issues/12")).toBe("");
  expect(prName("https://gitlab.com/me/app/pull/12")).toBe("");
});

test("a task says what it waits for until that is closed", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => task({ id, status: "ready" }));
  const blockers = blockersByTask([{ from: "a", to: "c" }, { from: "b", to: "c" }, { from: "gone", to: "c" }]);
  const waits = (over: Partial<Issue>, all = { a, b, c }) => openBlockers({ ...c, ...over }, blockers, all).map((i) => i.id);
  expect(waits({})).toEqual(["a", "b"]);
  expect(waits({}, { a: { ...a, status: "done" }, b: { ...b, status: "dropped" }, c })).toEqual([]);
  expect(waits({ status: "done" })).toEqual([]);
  expect(openBlockers(a, blockers, { a, b, c })).toEqual([]);
  expect(blockersByTask(undefined)).toEqual({});
});

test("builds by the task that waits for them, and addresses that name one run", () => {
  const b = { id: "b", issueId: "a" } as Build;
  expect(buildsByTask([b, { ...b, id: "c" }]).a.map((x) => x.id)).toEqual(["b", "c"]);
  expect(buildsByTask(undefined)).toEqual({});
  expect(isRun(" https://github.com/me/app/actions/runs/12/job/3")).toBe(true);
  for (const no of ["release.yml", "https://github.com/me/app/actions/workflows/ci.yml", ""]) expect(isRun(no)).toBe(false);
});

describe("Command bar order", () => {
  const c = (group: string, label: string, score: number) => ({ group, label, score });
  const found = [c("This task", "Move A-1 to Done", 10), c("Actions", "Release notes", 9.9), c("This task", "Release A-1", 9.8), c("Tasks", "Release it", 8), c("Projects", "Pre-release", 9.9)];
  test("matching tasks come before commands, and each group is there once", () => {
    const groups = groupCommands(found, "release").map((x) => x.group);
    expect(groups).toEqual(["Tasks", "This task", "This task", "Actions", "Projects"]);
  });
  test("the start of a project's name puts projects first", () => {
    expect(groupCommands(found, "pre")[0].label).toBe("Pre-release");
  });
  test("with nothing typed, groups keep their order", () => {
    expect(groupCommands([c("Actions", "a", 1), c("Navigate", "b", 1), c("Actions", "c", 1)], "").map((x) => x.label)).toEqual(["a", "c", "b"]);
  });
});

test("a milestone's progress leaves out dropped tasks and other milestones", () => {
  const t = (status: string, milestoneId: string | null = "m") => ({ status, milestoneId }) as Issue;
  const p = progress([t("done"), t("doing"), t("verify"), t("needs_you"), t("ready"), t("later"), t("dropped"), t("done", "n"), t("done", null)], "m");
  expect(p).toEqual({ total: 6, done: 1, active: 2, waiting: 1, rest: 2 });
});

test("the current milestone is the open one due first, then the undated", () => {
  const m = (name: string, due: string | null, state = "open", projectId = "p") => ({ name, due, state, projectId }) as Milestone;
  const all = [m("later", null), m("b", "2027-02-01"), m("a", "2027-01-01"), m("past", "2026-01-01", "done"), m("other", "2026-01-01", "open", "q")];
  expect(openMilestones(all, "p").map((x) => x.name)).toEqual(["a", "b", "later"]);
});

test("the standup speaks up about a milestone only when there is something to decide", () => {
  const p = (total: number, done: number) => ({ total, done, active: 0, waiting: 0, rest: total - done });
  const why = (due: string | null, of = p(3, 1)) => milestoneAdvice({ id: "m", name: "1.0", due } as Milestone, of, "2027-01-10")?.why ?? null;
  expect(why("2027-01-07")).toBe("1.0 was due 3 days ago with 2 tasks open");
  expect(why("2027-01-10", p(0, 0))).toBe("1.0 is due today with no tasks in it");
  expect(why("2027-01-17", p(2, 1))).toBe("1.0 is due in 7 days with 1 task open");
  expect(why(null, p(2, 2))).toBe("every task of 1.0 is done");
  const out = (of: ReturnType<typeof p>) => milestoneAdvice({ id: "m", name: "1.0", due: "2027-01-01", release: { tag: "v1.0.0", url: "" } } as Milestone, of, "2027-01-10");
  expect(out(p(3, 1))).toEqual({ milestoneId: "m", recommend: "Close it", why: "v1.0.0 is out with 2 tasks of 1.0 open" });
  for (const quiet of [why("2027-01-18"), why(null), why("2027-01-12", p(0, 0))]) expect(quiet).toBeNull();
});

test("coming up: each active project's current milestone, and others within a month", () => {
  const projects = [project({ id: "a", stage: "building" }), project({ id: "b", stage: "paused" }), project({ id: "c", stage: "exploring" })];
  const m = (name: string, projectId: string, due: string | null) => ({ name, projectId, due, state: "open" }) as Milestone;
  const milestones = [m("a3", "a", "2027-06-01"), m("a2", "a", "2027-01-30"), m("a1", "a", "2027-01-20"), m("b1", "b", "2027-01-15"), m("c1", "c", null)];
  expect(comingUp({ projects, milestones }, "2027-01-10").map((x) => x.name)).toEqual(["a1", "a2", "c1"]);
});

test("a reached milestone says how early or late it was, by the person's day", () => {
  const note = (due: string | null, closedAt: string, tasks = 7, artifacts = 1) => reachedNote({ id: "m", due, closedAt } as Milestone, tasks, artifacts, "Asia/Bangkok");
  expect(note("2027-01-13", "2027-01-12T03:00:00Z")).toBe("1 day early. 7 tasks, 1 artifact.");
  expect(note("2027-01-13", "2027-01-12T20:00:00Z")).toBe("On the day. 7 tasks, 1 artifact.");
  expect(note("2027-01-10", "2027-01-12T03:00:00Z", 0, 0)).toBe("2 days late.");
  expect(note(null, "2027-01-12T03:00:00Z", 1, 0)).toBe("1 task.");
});
