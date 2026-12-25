import type {
  Artifact,
  Comment,
  DoneCheck,
  Issue,
  IssueType,
  Milestone,
  Place,
  Priority,
  Project,
  Session,
  Snapshot,
  Stage,
  Status,
  Track,
  User,
} from "./types";
import { withBadges } from "./rules";

/**
 * Deterministic demo workspace: one person running AI-agent projects at every
 * stage of the lifecycle. Shows tracks, milestones, "needs you" steps by
 * place, Done-when checks, a carried-over Today plan, places and artifacts.
 */

const users: User[] = [
  { id: "u1", name: "Alex Rivera", initials: "AR", color: "#3b5bdb", priorities: "", workStyle: "", persona: null, timeZone: "UTC" },
];

const day = 86_400_000;
const hour = 3_600_000;

interface ProjectRow {
  id: string;
  key: string;
  name: string;
  stage: Stage;
  stageNote?: string;
  /** Days from today; for paused projects. */
  wakeIn?: number;
  idleDays?: number;
  brief: string;
  rules?: string;
  ageDays: number;
  /** Days since anything happened. */
  idle: number;
}

const PROJECTS: ProjectRow[] = [
  { id: "p1", key: "GLASS", name: "Slowglass reverb", stage: "building", brief: "A reverb plugin (VST3, AU, CLAP) with a Freeze button that holds a chord for ever.", rules: "Never push tags.\nAsk before touching the sound.", ageDays: 60, idle: 0 },
  { id: "p2", key: "CRUMB", name: "Crumb", stage: "shipped", brief: "A sourdough timer for iPhone.", ageDays: 55, idle: 0 },
  { id: "p3", key: "BUS", name: "Night bus", stage: "exploring", brief: "A small game about the last bus home.", ageDays: 45, idle: 0 },
  { id: "p4", key: "GREM", name: "Invoice gremlin", stage: "building", brief: "Reads receipts, writes invoices, complains.", ageDays: 40, idle: 1 },
  { id: "p5", key: "FERN", name: "Plant pager", stage: "exploring", brief: "Pages you when the basil is thirsty.", ageDays: 30, idle: 2 },
  { id: "p6", key: "MOTH", name: "Moth radio", stage: "building", brief: "Internet radio for people who can't sleep.", ageDays: 25, idle: 1 },
  { id: "p7", key: "TINY", name: "Tiny museum", stage: "exploring", brief: "One object a day.", ageDays: 12, idle: 3 },
];

const TRACKS: [string, string, string][] = [
  ["t1", "p1", "Sound"],
  ["t2", "p1", "Editor"],
  ["t3", "p1", "Release"],
];

interface TaskRow {
  project: string;
  track?: string;
  type?: IssueType;
  summary: string;
  status: Status;
  priority?: Priority;
  milestone?: string;
  needsWhere?: string;
  needsStep?: string;
  needsChoices?: string[];
  doneWhen?: DoneCheck[];
  resolution?: string;
  description?: string;
  labels?: string[];
  ageDays: number;
  touched: number;
}

const TASKS: TaskRow[] = [
  { project: "p1", track: "t1", summary: "Shimmer engine, mono to stereo", status: "done", milestone: "m1", ageDays: 30, touched: 4 },
  { project: "p1", track: "t2", summary: "Resizable editor", status: "done", milestone: "m1", ageDays: 30, touched: 2 },
  { project: "p1", track: "t1", type: "bug", summary: "Freeze clicks when you let go", status: "ready", priority: "high", milestone: "m1", doneWhen: [
    { text: "Test: the release fades over 20 ms", evidence: null },
    { text: "Renders match the reference", evidence: null },
    { text: "No click on headphones", evidence: null },
  ], ageDays: 6, touched: 0 },
  { project: "p1", track: "t1", summary: "Pick the tail for Freeze", status: "ready", priority: "high", milestone: "m1", ageDays: 5, touched: 1 },
  { project: "p1", track: "t2", summary: "Preset browser with search", status: "ready", milestone: "m1", ageDays: 5, touched: 1 },
  { project: "p1", track: "t1", summary: "Keep CPU under 3% at 96 kHz", status: "ready", milestone: "m1", ageDays: 5, touched: 1 },
  { project: "p1", track: "t3", summary: "Sign the Mac build", status: "ready", milestone: "m1", ageDays: 5, touched: 1 },
  { project: "p2", summary: "Alarm rings while the phone is locked", status: "doing", priority: "high", ageDays: 4, touched: 0 },
  { project: "p2", summary: "Dark mode for 5 am bakers", status: "ready", ageDays: 4, touched: 1 },
  { project: "p3", summary: "Rain on the windscreen", status: "doing", ageDays: 4, touched: 0 },
  { project: "p3", summary: "The driver hums", status: "ready", ageDays: 4, touched: 1 },
  { project: "p4", summary: "Read a crumpled receipt", status: "doing", ageDays: 4, touched: 1 },
  { project: "p5", summary: "Basil sensor, second try", status: "ready", ageDays: 4, touched: 2 },
  { project: "p6", summary: "Sleep timer that fades out", status: "doing", ageDays: 4, touched: 1 },
  { project: "p7", summary: "Pick object number one", status: "ready", ageDays: 4, touched: 3 },
];

export interface Seed extends Snapshot {
  comments: Comment[];
  sessions: Session[];
  dayPlan: { day: number; issueId: string; slot: "must" | "stretch"; carried: number; ord: number }[];
}

export function seed(): Seed {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const t0 = today.getTime();
  const iso = (t: number) => new Date(t).toISOString();
  const date = (t: number) => iso(t).slice(0, 10);

  const projects: Project[] = withBadges(PROJECTS.map((p) => ({
    id: p.id,
    key: p.key,
    short: "",
    color: "",
    name: p.name,
    nextNumber: 1,
    stage: p.stage,
    stageNote: p.stageNote ?? "",
    stageAt: iso(t0 - Math.min(p.ageDays, p.idle + 1) * day),
    wakeOn: p.wakeIn === undefined ? null : date(t0 + p.wakeIn * day),
    idleDays: p.idleDays ?? 14,
    brief: p.brief,
    rules: p.rules ?? "",
    createdAt: iso(t0 - p.ageDays * day),
    activeAt: iso(t0 - p.idle * day + 9 * hour),
    checkWarnings: true,
    notify: true,
    demo: true,
  })));
  const byId = Object.fromEntries(projects.map((p) => [p.id, p]));

  const tracks: Track[] = TRACKS.map(([id, projectId, name], i) => ({
    id,
    projectId,
    name,
    description: "",
    state: "active",
    supersededBy: null,
    order: i,
  }));

  const milestones: Milestone[] = [{ id: "m1", projectId: "p1", name: "1.0", description: "Signed builds load in Logic and Reaper.", due: date(t0 + 12 * day), state: "open", closedAt: null }];

  const issues: Issue[] = TASKS.map((t, n) => {
    const p = byId[t.project];
    const num = p.nextNumber++;
    return {
      id: `i${n + 1}`,
      projectId: t.project,
      key: `${p.key}-${num}`,
      type: t.type ?? "task",
      summary: t.summary,
      description: t.description ?? "",
      status: t.status,
      priority: t.priority ?? "medium",
      assigneeId: null,
      reporterId: "u1",
      trackId: t.track ?? null,
      milestoneId: t.milestone ?? null,
      needsWhere: t.status === "needs_you" ? (t.needsWhere ?? null) : null,
      needsStep: t.status === "needs_you" ? (t.needsStep ?? "") : "",
      needsChoices: t.status === "needs_you" ? (t.needsChoices ?? []) : [],
      answered: null,
      doneWhen: t.doneWhen ?? [],
      resolution: t.resolution ?? "",
      supersededBy: null,
      labels: t.labels ?? [],
      rank: (n + 1) * 1000,
      createdAt: iso(t0 - t.ageDays * day),
      updatedAt: iso(t0 - t.touched * day + 9 * hour),
    };
  });

  const places: Place[] = [];
  const artifacts: Artifact[] = [];
  const sessions: Session[] = [];
  const comments: Comment[] = [
    { id: "c1", issueId: "i3", authorId: "u1", kind: "log", sessionId: null, body: "**Found** the buffer stops in the middle of a wave. That is the click.\n**Next** fade it out over 20 ms, then test.", createdAt: iso(t0 - 1 * day + 22 * hour) },
  ];
  const dayPlan = [
    { day: 0, issueId: "i3", slot: "must" as const, carried: 0, ord: 1 },
    { day: 0, issueId: "i8", slot: "must" as const, carried: 0, ord: 2 },
    { day: 0, issueId: "i10", slot: "stretch" as const, carried: 0, ord: 3 },
  ];

  return {
    me: "u1",
    projects,
    users,
    tracks,
    milestones,
    places,
    artifacts,
    issues,
    comments,
    sessions,
    dayPlan,
  };
}
