import type { Issue, IssuePatch, Milestone, Project, ProjectPatch, Ref, Snapshot } from "./types";
import { ACTIVE_STAGES, isOpen } from "./types";

/**
 * Pivot's rules, shared by the offline repository and the optimistic store.
 * The server enforces the same ones (migration 0005 triggers), with the same
 * messages, so a change refused here would be refused there too.
 */

/** Old status names (imports, old clients) mapped to the new flow. */
const LEGACY: Record<string, Issue["status"]> = { todo: "ready", in_progress: "doing", in_review: "verify" };

/** Apply a patch to an issue as the server would, or explain why it can't. */
export function applyIssue(cur: Issue | null, patch: IssuePatch): { next: Partial<Issue> } | { error: string } {
  const next = { ...(cur ?? {}), ...patch } as Issue;
  next.status = LEGACY[next.status] ?? next.status;
  if (next.status !== "needs_you") next.needsWhere = null;
  const entering = (s: Issue["status"]) => next.status === s && cur?.status !== s;
  if (entering("done") && !next.resolution) {
    const unmet = (next.doneWhen ?? []).filter((c) => !c.evidence?.trim()).length;
    if (unmet)
      return {
        error: `${unmet} Done-when check(s) on ${next.key} have no evidence: add evidence, or close with a resolution saying why`,
      };
  }
  if (entering("dropped") && !next.resolution && !next.supersededBy && !next.external)
    return { error: `Say why ${next.key} is dropped, or name the task that supersedes it` };
  return { next };
}

/** Check a stage change as the server's check_stage trigger does. */
export function applyStage(cur: Project, patch: ProjectPatch): { next: Project } | { error: string } {
  const next = { ...cur, ...patch };
  if (patch.stage && patch.stage !== cur.stage) {
    const t = new Date().toISOString();
    next.stageAt = t;
    next.activeAt = t;
    if (cur.stage === "paused") next.wakeOn = patch.wakeOn ?? null;
  }
  if (next.stage === "abandoned" && !next.stageNote.trim())
    return { error: `Say why ${next.name} is abandoned: the note is what makes it revivable` };
  if (next.stage === "paused" && !next.wakeOn && !next.stageNote.trim())
    return { error: `Give ${next.name} a wake date or the condition it waits for` };
  return { next };
}

/** Guess a reference's kind from its URL. */
export function refKind(url: string): Ref["kind"] {
  if (/\/pull\/\d+|\/merge_requests\/\d+/.test(url)) return "pr";
  if (/\/commit\/[0-9a-f]{7,}/.test(url)) return "commit";
  if (/\/tree\//.test(url)) return "branch";
  if (/docs\.google|notion\.so|\/artifact\/|\.md$|confluence/.test(url)) return "doc";
  return "url";
}

/** Project key from a name: initials, else the first letters, made unique. */
export function projectKey(name: string, taken: string[]): string {
  const words = name.toUpperCase().match(/[A-Z0-9]+/g) ?? ["P"];
  let base = words.length > 1 ? words.map((w) => w[0]).join("").slice(0, 5) : words[0].slice(0, 5);
  if (base.length < 2) base = (base + "PX").slice(0, 2);
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}${n}`;
  return key;
}

const DAY = 86_400_000;
/** Today in a time zone, YYYY-MM-DD. */
export function todayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from.slice(0, 10))) / DAY);

export interface ProjectPulse {
  project: Project;
  idle: number;
  stale: boolean;
  open: number;
  nextMilestone: Milestone | null;
}

export interface Recommendation {
  projectId: string;
  recommend: string;
  why: string;
}

/** The Home screen's numbers, as the server's /api/home computes them. */
export function pulse(s: Pick<Snapshot, "projects" | "issues" | "milestones">, today: string) {
  const open = new Map<string, number>();
  for (const i of s.issues) if (isOpen(i.status)) open.set(i.projectId, (open.get(i.projectId) ?? 0) + 1);
  const alive: ProjectPulse[] = s.projects
    .filter((p) => ACTIVE_STAGES.includes(p.stage))
    .map((p) => {
      const idle = Math.max(0, daysBetween(p.activeAt, today));
      const nextMilestone =
        s.milestones
          .filter((m) => m.projectId === p.id && m.state === "open")
          .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.name.localeCompare(b.name))[0] ?? null;
      return { project: p, idle, stale: idle >= p.idleDays, open: open.get(p.id) ?? 0, nextMilestone };
    })
    .sort((a, b) => b.project.activeAt.localeCompare(a.project.activeAt));
  const waking = s.projects.filter((p) => p.stage === "paused" && p.wakeOn && p.wakeOn <= today);
  const recommendations: Recommendation[] = [
    ...alive
      .filter((a) => a.stale)
      .map((a) =>
        a.open === 0
          ? { projectId: a.project.id, recommend: "Retire or ship", why: "nothing open" }
          : a.project.stage === "exploring"
            ? { projectId: a.project.id, recommend: "Abandon or pause", why: "an idle experiment" }
            : { projectId: a.project.id, recommend: "Pause", why: "idle past its window with open work" },
      ),
    ...waking.map((p) => ({ projectId: p.id, recommend: "Revive or re-pause", why: `wake date ${p.wakeOn} reached` })),
  ];
  return { alive, waking, recommendations };
}

/** Needs-you items grouped by where the human step happens. */
export function needsYouByPlace(issues: Issue[]): [string, Issue[]][] {
  const groups = new Map<string, Issue[]>();
  for (const i of issues.filter((x) => x.status === "needs_you").sort((a, b) => a.rank - b.rank)) {
    const w = i.needsWhere?.trim() || "Anywhere";
    groups.set(w, [...(groups.get(w) ?? []), i]);
  }
  return [...groups.entries()].sort(([a], [b]) => (a === "Anywhere" ? 1 : b === "Anywhere" ? -1 : a.localeCompare(b)));
}
