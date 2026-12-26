import type { Block, Build, Issue, Place, IssuePatch, Milestone, Project, ProjectPatch, Ref, Snapshot, Token, User } from "./types";
import { ACTIVE_STAGES, isOpen, SHELVED_STAGES } from "./types";

/**
 * Stephen's rules, shared by the offline repository and the optimistic store.
 * The server enforces the same ones (migration 0005 triggers), with the same
 * messages, so a change refused here would be refused there too.
 */

/** Old status names (imports, old clients) mapped to the new flow. */
const LEGACY: Record<string, Issue["status"]> = { todo: "ready", in_progress: "doing", in_review: "verify" };

/** Apply a patch to an issue as the server would, or explain why it can't. */
export function applyIssue(cur: Issue | null, patch: IssuePatch): { next: Partial<Issue> } | { error: string } {
  const next = { ...(cur ?? {}), ...patch } as Issue;
  next.status = LEGACY[next.status] ?? next.status;
  if (next.status !== "needs_you") Object.assign(next, { needsWhere: null, needsStep: "", needsChoices: [] });
  if (next.status !== "ready") next.answered = null;
  const entering = (s: Issue["status"]) => next.status === s && cur?.status !== s;
  if (entering("dropped") && !next.resolution && !next.supersededBy && !next.external)
    return { error: `Say why ${next.key} is dropped, or name the task that supersedes it` };
  return { next };
}

/** Done-when checks without evidence. A task can be Done with these, after a warning. */
export const unmetChecks = (i: Pick<Issue, "doneWhen">) => i.doneWhen.filter((c) => !c.evidence?.trim());

/** The tasks each one waits for, from the pairs the server sends. */
export function blockersByTask(blocks: Block[] = []): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const { from, to } of blocks) (out[to] ??= []).push(from);
  return out;
}

/** The builds each task waits for. */
export function buildsByTask(builds: Build[] = []): Record<string, Build[]> {
  const out: Record<string, Build[]> = {};
  for (const b of builds) (out[b.issueId] ??= []).push(b);
  return out;
}

/** The address of one run on GitHub, which needs no branch. */
export const isRun = (s: string) => /^(https?:\/\/)?github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+/.test(s.trim());

/** The address of a workflow's page on GitHub, which still needs a branch, tag or commit. */
export const isWorkflow = (s: string) => /^(https?:\/\/)?github\.com\/[^/]+\/[^/]+\/actions\/workflows\/[\w.-]+\.ya?ml([?#]|$)/.test(s.trim());

/** The GitHub repositories of a project. One it lists by its old name too counts once. */
export const reposOf = (places: Record<string, Pick<Place, "projectId" | "repo">>, project: string) =>
  [...new Set(Object.values(places).flatMap((p) => (p.projectId === project && p.repo ? [p.repo] : [])))].sort();

/** Open, and no check lacks evidence, also when it has none: one click makes it Done. */
export const readyForDone = (i: Pick<Issue, "doneWhen" | "status">) => isOpen(i.status) && !unmetChecks(i).length;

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

/** "app #12" for a GitHub pull request's address; "" for any other. */
export function prName(url: string): string {
  const m = /^https?:\/\/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(url);
  return m ? `${m[1]} #${m[2]}` : "";
}

/** A pasted link as a URL: `https://` is added when missing. Null if it isn't a web address. */
export function webUrl(text: string): string | null {
  const t = text.trim();
  const full = /^https?:\/\//i.test(t) ? t : /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*(:\d+)?([/?#]|$)/i.test(t) ? `https://${t}` : "";
  return full && !/\s/.test(full) && URL.canParse(full) ? full : null;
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

/** Badge colours for projects, in the order new projects take them. Mirrored in 0008_project_badge.sql. */
export const PROJECT_COLORS = [
  "#3b5bdb", "#e8590c", "#2b8a3e", "#c2255c", "#7048e8", "#0c8599",
  "#a61e4d", "#5c940d", "#1971c2", "#d9480f", "#862e9c", "#495057",
] as const;
export const SHORT_RE = /^[A-Z][A-Z0-9]$/;

/**
 * A free two-character badge for a project: initials of the first two words,
 * else its first two letters, else the key's, else the first letter with each
 * later letter or a digit. Mirrored in pivot_short() (0008_project_badge.sql).
 */
export function projectShort(name: string, key: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.toUpperCase()));
  const words = name.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  const letters = words.join("");
  const tries: string[] = [];
  if (words.length > 1) tries.push(words[0]![0] + words[1]![0]);
  tries.push(letters.slice(0, 2), key.toUpperCase().slice(0, 2));
  const first = (letters.match(/[A-Z]/) ?? key.match(/[A-Z]/) ?? ["P"])[0];
  for (const c of letters.slice(letters.indexOf(first) + 1)) tries.push(first + c);
  for (const c of "23456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") tries.push(first + c);
  for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") tries.push(a + b);
  return tries.find((t) => SHORT_RE.test(t) && !used.has(t)) ?? "ZZ";
}

/** Give projects from older data (no badge yet) a free short and a colour, oldest first. */
export function withBadges(projects: Project[]): Project[] {
  const taken = projects.map((p) => p.short).filter(Boolean);
  let n = 0;
  return [...projects]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((p) => {
      const i = n++;
      if (p.short && p.color) return p;
      const short = p.short || projectShort(p.name, p.key, taken);
      taken.push(short);
      return { ...p, short, color: p.color || PROJECT_COLORS[i % PROJECT_COLORS.length] };
    });
}

/** Readable text colour on a badge background. */
export function inkOn(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return "#fff";
  const [r, g, b] = m.slice(1).map((x) => {
    const c = parseInt(x, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#111318" : "#fff";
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
  /** Set when it is about a milestone. */
  milestoneId?: string;
  recommend: string;
  why: string;
}

/** Milestones in the order they come up: by date, then those without one. */
export const byDue = (a: Milestone, b: Milestone) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.name.localeCompare(b.name);

/** A project's open milestones, the current one first. */
export const openMilestones = (all: readonly Milestone[], projectId: string) => all.filter((m) => m.projectId === projectId && m.state === "open").sort(byDue);

export interface Progress {
  /** Dropped tasks don't count. */
  total: number;
  done: number;
  /** Doing and Verify. */
  active: number;
  /** Needs you. */
  waiting: number;
  rest: number;
}

/** How far a milestone's tasks are. The server counts the same way (milestone_progress). */
export function progress(issues: readonly Issue[], milestoneId: string): Progress {
  const p: Progress = { total: 0, done: 0, active: 0, waiting: 0, rest: 0 };
  for (const i of issues) {
    if (i.milestoneId !== milestoneId || i.status === "dropped") continue;
    p.total++;
    p[i.status === "done" ? "done" : i.status === "doing" || i.status === "verify" ? "active" : i.status === "needs_you" ? "waiting" : "rest"]++;
  }
  return p;
}

/** How a reached milestone went, in one line: "1 day early. 7 tasks, 3 artifacts." */
export function reachedNote(m: Milestone, tasks: number, artifacts: number, timeZone: string): string {
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const off = m.due && m.closedAt ? daysBetween(todayIn(timeZone, new Date(m.closedAt)), m.due) : null;
  const when = off === null ? "" : off === 0 ? "On the day" : `${count(Math.abs(off), "day")} ${off > 0 ? "early" : "late"}`;
  const what = [tasks && count(tasks, "task"), artifacts && count(artifacts, "artifact")].filter(Boolean).join(", ");
  return [when, what].filter(Boolean).map((x) => `${x}.`).join(" ");
}

/** A milestone due within this many days with open work gets a word in the standup. pivot/milestones.rs uses the same number. */
export const DUE_SOON = 7;

/** What to do about an open milestone, and why, when there is something to decide. */
export function milestoneAdvice(m: Milestone, p: Progress, today: string): Omit<Recommendation, "projectId"> | null {
  const open = p.total - p.done;
  if (p.total && !open) return { milestoneId: m.id, recommend: "Close it", why: `every task of ${m.name} is done` };
  if (m.release) {
    const left = open ? `${open} ${open === 1 ? "task" : "tasks"} of ${m.name} open` : `${m.name} is still open`;
    return { milestoneId: m.id, recommend: "Close it", why: `${m.release.tag} is out with ${left}` };
  }
  if (!m.due) return null;
  const due = daysBetween(today, m.due);
  if (due > DUE_SOON || (due > 0 && !open)) return null;
  const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const when = due < 0 ? `was due ${days(-due)} ago` : due === 0 ? "is due today" : `is due in ${days(due)}`;
  const left = open === 0 ? "no tasks in it" : `${open} ${open === 1 ? "task" : "tasks"} open`;
  return { milestoneId: m.id, recommend: "Move the date", why: `${m.name} ${when} with ${left}` };
}

/**
 * What is coming up across projects: the milestone each one is heading for, and any other due within a month.
 * The undated go last.
 */
export function comingUp(s: Pick<Snapshot, "projects" | "milestones">, today: string): Milestone[] {
  return s.projects
    .filter((p) => ACTIVE_STAGES.includes(p.stage))
    .flatMap((p) => openMilestones(s.milestones, p.id).filter((m, n) => n === 0 || (m.due && daysBetween(today, m.due) <= 30)))
    .sort(byDue);
}

/** The Home screen's numbers, as the server's /api/home computes them. */
export function pulse(s: Pick<Snapshot, "projects" | "issues" | "milestones">, today: string) {
  const open = new Map<string, number>();
  for (const i of s.issues) if (isOpen(i.status)) open.set(i.projectId, (open.get(i.projectId) ?? 0) + 1);
  const alive: ProjectPulse[] = s.projects
    .filter((p) => ACTIVE_STAGES.includes(p.stage))
    .map((p) => {
      const idle = Math.max(0, daysBetween(p.activeAt, today));
      const nextMilestone = openMilestones(s.milestones, p.id)[0] ?? null;
      return { project: p, idle, stale: idle >= p.idleDays, open: open.get(p.id) ?? 0, nextMilestone };
    })
    .sort((a, b) => b.project.activeAt.localeCompare(a.project.activeAt));
  const waking = s.projects.filter((p) => p.stage === "paused" && p.wakeOn && p.wakeOn <= today);
  const recommendations: Recommendation[] = [
    ...alive
      .flatMap((a) => openMilestones(s.milestones, a.project.id))
      .sort(byDue)
      .flatMap((m) => {
        const advice = milestoneAdvice(m, progress(s.issues, m.id), today);
        return advice ? [{ projectId: m.projectId, ...advice }] : [];
      }),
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

/** Tasks whose project isn't on the shelf. */
export function liveIssues(issues: Issue[], projects: Project[]): Issue[] {
  const shelved = new Set(projects.filter((p) => SHELVED_STAGES.includes(p.stage)).map((p) => p.id));
  return issues.filter((i) => !shelved.has(i.projectId));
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

/** Days without a change, log entry or link after which a Doing task counts as stuck. The standup skill uses the same number. */
export const STUCK_DAYS = 3;

/** Doing tasks nobody has touched for a while, quietest first, with the days since. */
export function stuckTasks(issues: Issue[], now = Date.now()): { issue: Issue; days: number }[] {
  return issues
    .filter((i) => i.status === "doing")
    .map((issue) => ({ issue, days: Math.floor((now - Date.parse(issue.updatedAt)) / DAY) }))
    .filter((x) => x.days >= STUCK_DAYS)
    .sort((a, b) => b.days - a.days);
}

/** The note an answer leaves on its task, as the server words it. */
export const answerNote = (a: { step: string; answer: string }) => `**Answered** ${a.answer}${a.step ? `\n**Step** ${a.step}` : ""}`;

/** Which first steps are done: an agent has called in, a project of your own exists, agents can read how you work. */
export function startSteps(s: {
  tokens: Pick<Token, "lastUsedAt">[];
  me?: Pick<User, "persona" | "priorities" | "workStyle">;
  projects: Pick<Project, "demo">[];
}) {
  return {
    agent: s.tokens.some((t) => !!t.lastUsedAt),
    project: s.projects.some((p) => !p.demo),
    style: !!(s.me?.persona || s.me?.priorities || s.me?.workStyle),
  };
}

/**
 * ⌘K results: each group once. Matching tasks come first, unless what's typed
 * starts a project's name; then the groups go by their best match.
 */
export function groupCommands<T extends { group: string; label: string; score: number }>(found: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  const groups = new Map<string, T[]>();
  for (const c of found) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  const rank = (name: string, items: T[]) => {
    if (!q) return 0;
    const best = Math.max(...items.map((c) => c.score));
    if (name === "Tasks") return 1000;
    return name === "Projects" && items.some((c) => c.label.toLowerCase().startsWith(q)) ? 2000 : best;
  };
  return [...groups]
    .map(([name, items]) => ({ rank: rank(name, items), items: items.sort((a, b) => b.score - a.score) }))
    .sort((a, b) => b.rank - a.rank)
    .flatMap((g) => g.items);
}
