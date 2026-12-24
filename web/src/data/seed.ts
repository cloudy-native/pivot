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
  {
    id: "p1",
    key: "TIDE",
    name: "Tidepool synth",
    stage: "shipped",
    brief:
      "A wavetable synth plugin (VST3, AU, CLAP) with an AI patch generator. 1.0 is out; 2.0 adds the generator and a resizable editor.",
    rules:
      "Do not trigger hosted CI to test fixes: batch them and run on my say-so.\nRelease builds are signed on the Mac only.\nNever push tags without asking.",
    ageDays: 60,
    idle: 0,
  },
  {
    id: "p2",
    key: "RECIPE",
    name: "Recipe agent",
    stage: "exploring",
    brief: "An agent that plans a week of dinners from what is in the fridge photo. Prototype in a notebook first.",
    ageDays: 9,
    idle: 1,
  },
  {
    id: "p3",
    key: "BOOK",
    name: "Family photo book",
    stage: "building",
    idleDays: 14,
    brief: "A printed book of 2026: agents sort and caption photos, I pick and lay out.",
    ageDays: 45,
    idle: 19,
  },
  {
    id: "p4",
    key: "CHESS",
    name: "Chess engine",
    stage: "paused",
    stageNote: "After Tidepool 2.0 ships.",
    wakeIn: 12,
    brief: "A small NNUE chess engine, trained on self-play.",
    ageDays: 80,
    idle: 30,
  },
  {
    id: "p5",
    key: "BOT",
    name: "Crypto trading bot",
    stage: "abandoned",
    stageNote: "Backtests never beat buy-and-hold after fees. Learned: start from the fee model, not the signal.",
    brief: "",
    ageDays: 120,
    idle: 50,
  },
  {
    id: "p6",
    key: "POD",
    name: "Podcast summariser",
    stage: "spark",
    brief: "Summaries of the five podcasts I never finish, with timestamps to jump in.",
    ageDays: 2,
    idle: 2,
  },
  {
    id: "p7",
    key: "SITE",
    name: "Personal site",
    stage: "retired",
    brief: "Astro site, replaced by the studio site.",
    ageDays: 200,
    idle: 90,
  },
];

const TRACKS: [string, string, string][] = [
  ["t1", "p1", "Plugin"],
  ["t2", "p1", "Patch generator"],
  ["t3", "p1", "Website"],
  ["t4", "p1", "Launch media"],
  ["t5", "p3", "Sorting"],
  ["t6", "p3", "Layout"],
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
  // Tidepool: plugin
  {
    project: "p1",
    track: "t1",
    type: "bug",
    summary: "Windows: plugin fails to load in Reaper (DLL not found)",
    status: "needs_you",
    priority: "highest",
    milestone: "m1",
    needsWhere: "Windows laptop",
    needsStep: "Install the release build and open the VST3 and the CLAP in Reaper. Do both load?",
    description:
      "**Symptom**\n\nReaper fails to load the VST3 on Windows.\n\n**Cause**\n\nHosts that use plain LoadLibrary don't search the plugin's folder, so the Rust DLL wasn't found.\n\n**Fix**\n\nDelay-load the DLL and load it from beside the plugin (PR 93).",
    doneWhen: [
      { text: "VST3 and CLAP load in Reaper from the release build", evidence: null },
      { text: "macOS regression check passes", evidence: null },
    ],
    ageDays: 12,
    touched: 0,
  },
  { project: "p1", track: "t1", summary: "Editor scales to fit low-resolution screens", status: "done", milestone: "m1", doneWhen: [{ text: "Checked at 1366x768 on Windows and macOS", evidence: "Screenshots attached to the PR" }], ageDays: 12, touched: 3 },
  { project: "p1", track: "t1", summary: "Build signed release artifacts from the 2.0.0 tag", status: "doing", labels: ["installer"], priority: "high", milestone: "m1", ageDays: 20, touched: 0 },
  { project: "p1", track: "t1", type: "bug", summary: "Windows build copies the VST3 to Program Files (x86)", status: "ready", labels: ["windows", "installer"], priority: "medium", ageDays: 12, touched: 4 },
  { project: "p1", track: "t1", summary: "macOS regression check for the DLL fix", status: "needs_you", labels: ["mac"], needsWhere: "Mac", needsStep: "Open the 2.0 build in Logic and Reaper on the Mac and play a preset.", milestone: "m1", ageDays: 10, touched: 1 },
  { project: "p1", track: "t1", summary: "Run the manual release test plan on the 2.0 builds", status: "ready", priority: "high", milestone: "m1", ageDays: 20, touched: 2 },
  { project: "p1", track: "t1", summary: "Add AUv3 format", status: "dropped", resolution: "Too few hosts use it; revisit after 2.0.", ageDays: 25, touched: 15 },
  // Tidepool: patch generator
  { project: "p1", track: "t2", type: "bug", summary: "Generator gives identical patches at the default randomness", status: "verify", priority: "high", milestone: "m1", doneWhen: [{ text: "Ten generations at default settings are all different", evidence: "test run 2026-12-19, 10/10 distinct" }, { text: "Unit test added", evidence: null }], ageDays: 8, touched: 1 },
  { project: "p1", track: "t2", summary: "Raise test coverage from 63% to 75%", status: "later", ageDays: 40, touched: 30 },
  { project: "p1", track: "t2", summary: "Train on phrase and cadence tokens", status: "later", ageDays: 40, touched: 30 },
  // Tidepool: website
  { project: "p1", track: "t3", summary: "Website docs for the resizable editor", status: "done", milestone: "m1", ageDays: 10, touched: 6 },
  { project: "p1", track: "t3", summary: "Take new screenshots for the docs", status: "ready", milestone: "m1", ageDays: 6, touched: 1 },
  { project: "p1", track: "t3", summary: "Approve the store listing copy", status: "needs_you", needsWhere: "Decide", needsStep: "Which opening line should the listing use?", needsChoices: ["Patches that surprise you", "A synth that writes its own patches"], milestone: "m1", ageDays: 15, touched: 2 },
  // Tidepool: launch media
  { project: "p1", track: "t4", summary: "Hero loop: refresh the 10 s teaser", milestone: "m2", status: "ready", ageDays: 15, touched: 5 },
  { project: "p1", track: "t4", summary: "Long form walkthrough, about 5 minutes", milestone: "m2", status: "doing", ageDays: 15, touched: 1 },
  { project: "p1", track: "t4", summary: "Overview video, 2-3 minutes", status: "dropped", resolution: "Superseded by the long form walkthrough.", ageDays: 15, touched: 4 },
  { project: "p1", track: "t4", summary: "Orchestral demo: audio plus multi-track footage", status: "later", ageDays: 15, touched: 15 },
  // Recipe agent
  { project: "p2", summary: "Spike: fridge photo to ingredient list with a vision model", milestone: "m3", status: "done", doneWhen: [{ text: "20 test photos, ingredients listed", evidence: "notebook run: 17/20 correct" }], ageDays: 9, touched: 3 },
  { project: "p2", summary: "Spike: plan 7 dinners from an ingredient list", milestone: "m3", status: "doing", ageDays: 5, touched: 1 },
  { project: "p2", summary: "Decide: keep exploring or shelve", milestone: "m3", status: "ready", ageDays: 2, touched: 2 },
  // Photo book
  { project: "p3", track: "t5", summary: "Sort 2026 photos by month and drop near-duplicates", milestone: "m4", status: "done", ageDays: 40, touched: 20 },
  { project: "p3", track: "t5", summary: "Caption the best 200 photos", milestone: "m4", status: "doing", ageDays: 30, touched: 19 },
  { project: "p3", track: "t6", summary: "Pick a print service and page size", milestone: "m4", status: "ready", ageDays: 30, touched: 19 },
  { project: "p3", track: "t6", summary: "Choose the cover photo", milestone: "m4", status: "needs_you", needsWhere: "Decide", needsStep: "Pick one of the three cover photos in the Covers folder.", ageDays: 25, touched: 19 },
  // Chess
  { project: "p4", summary: "Self-play data generator", status: "done", ageDays: 70, touched: 35 },
  { project: "p4", summary: "Train the first NNUE net", status: "ready", ageDays: 60, touched: 30 },
  // Bot
  { project: "p5", summary: "Backtest the momentum signal with fees", status: "done", ageDays: 100, touched: 55 },
  { project: "p5", summary: "Paper-trade for a month", status: "dropped", resolution: "Project abandoned.", ageDays: 90, touched: 50 },
  // Podcast
  { project: "p6", summary: "Check which podcasts publish transcripts", status: "ready", ageDays: 2, touched: 2 },
  // Site
  { project: "p7", summary: "Redirect the old domain", status: "done", ageDays: 100, touched: 90 },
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

  const milestones: Milestone[] = (
    [
      ["m1", "p1", "2.0.0", "Signed builds load in Logic and Reaper on both systems, and the release page is up.", 20],
      ["m2", "p1", "Launch week", "The walkthrough and the teaser are out, and people can find them.", 34],
      // An experiment heads for a decision, not a date.
      ["m3", "p2", "Keep it or drop it", "I know whether it plans a week of dinners I would cook.", null],
      ["m4", "p3", "Order the print", "The book is at the printer in time for the family dinner.", 6],
    ] as const
  ).map(([id, projectId, name, description, due]) => ({ id, projectId, name, description, due: due === null ? null : date(t0 + due * day), state: "open", closedAt: null }));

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
  // The dropped overview video points at the walkthrough that replaced it.
  issues[15].supersededBy = issues[14].id;

  const places: Place[] = [
    { id: "pl1", projectId: "p1", kind: "git", location: "github.com/example/tidepool", description: "Source of truth; PRs land here", paths: {} },
    {
      id: "pl2",
      projectId: "p1",
      kind: "local",
      location: "~/source/tidepool",
      description: "Plugin code; release builds run here",
      paths: { MacBook: "~/source/tidepool", "Windows laptop": "C:\\src\\tidepool" },
    },
    { id: "pl3", projectId: "p1", kind: "cloud", location: "s3://tidepool-releases", description: "Signed installers for each release", paths: {} },
    { id: "pl4", projectId: "p1", kind: "synced", location: "iCloud Drive/Tidepool/Media", description: "Raw video footage, Mac only", paths: { MacBook: "~/Library/Mobile Documents/com~apple~CloudDocs/Tidepool/Media" } },
    { id: "pl5", projectId: "p1", kind: "site", location: "https://tidepool.example.com", description: "Public product page and docs", paths: {} },
    { id: "pl6", projectId: "p2", kind: "local", location: "~/notebooks/recipe-agent", description: "Prototype notebooks", paths: {} },
    { id: "pl7", projectId: "p3", kind: "synced", location: "OneDrive/Photos/2026", description: "All 2026 photos, sorted by month", paths: {} },
  ];

  const artifacts: Artifact[] = [
    {
      id: "a1",
      projectId: "p1",
      issueId: issues[2].id,
      sessionId: "se1",
      placeId: "pl3",
      milestoneId: "m1",
      name: "Tidepool 2.0.0-rc1 Windows installer",
      kind: "build",
      location: "s3://tidepool-releases/2.0.0-rc1/Tidepool-win.zip",
      description: "Signed VST3 and CLAP, combined build",
      status: "draft",
      expiresAt: iso(t0 + 3 * day),
      createdAt: iso(t0 - 1 * day + 14 * hour),
    },
    {
      id: "a2",
      projectId: "p1",
      issueId: issues[1].id,
      sessionId: null,
      placeId: "pl5",
      milestoneId: "m1",
      name: "Resizable editor docs",
      kind: "doc",
      location: "https://tidepool.example.com/docs/window-size",
      description: "Published with the 2.0 docs",
      status: "published",
      expiresAt: null,
      createdAt: iso(t0 - 6 * day),
    },
    {
      id: "a3",
      projectId: "p1",
      issueId: issues[14].id,
      sessionId: null,
      placeId: "pl4",
      milestoneId: "m2",
      name: "Walkthrough rough cut",
      kind: "video",
      location: "iCloud Drive/Tidepool/Media/walkthrough-v3.mov",
      description: "4:50, needs callouts",
      status: "draft",
      expiresAt: null,
      createdAt: iso(t0 - 2 * day),
    },
  ];

  const sessions: Session[] = [
    {
      id: "se1",
      projectId: "p1",
      memberId: "u1",
      agent: "Claude Code",
      model: "claude-opus-5-5",
      repo: "github.com/example/tidepool",
      branch: "fix/dll-delay-load",
      device: "MacBook",
      summary: "Delay-loaded the Rust DLL, added loader tests, built rc1. Handed the Reaper check to you.",
      costUsd: 1.84,
      startedAt: iso(t0 - 1 * day + 10 * hour),
      endedAt: iso(t0 - 1 * day + 12 * hour),
    },
    {
      id: "se2",
      projectId: "p2",
      memberId: "u1",
      agent: "Claude Code",
      model: "claude-sonnet-5-5",
      repo: "",
      branch: "",
      device: "MacBook",
      summary: "Dinner planner prompt v2; 5 of 7 plans used only fridge items.",
      costUsd: 0.42,
      startedAt: iso(t0 - 1 * day + 15 * hour),
      endedAt: iso(t0 - 1 * day + 16 * hour),
    },
  ];

  const comments: Comment[] = [
    {
      id: "c1",
      issueId: issues[0].id,
      authorId: "u1",
      kind: "log",
      sessionId: "se1",
      body: "**Did** delay-load the DLL and load it from beside the plugin; loader tests pass.\n**Found** the build copied to Program Files (x86), so Reaper loaded a stale copy (TIDE-4).\n**Next** load rc1 in Reaper on the Windows laptop.",
      createdAt: iso(t0 - 1 * day + 12 * hour),
    },
    {
      id: "c2",
      issueId: issues[0].id,
      authorId: "u1",
      kind: "note",
      sessionId: null,
      body: "Will test on the Windows laptop tonight.",
      createdAt: iso(t0 - 1 * day + 18 * hour),
    },
    {
      id: "c3",
      issueId: issues[7].id,
      authorId: "u1",
      kind: "log",
      sessionId: "se1",
      body: "**Did** seed the sampler per generation instead of per session.\n**Next** add the unit test, then close.",
      createdAt: iso(t0 - 1 * day + 11 * hour),
    },
  ];

  // Today: two musts (one carried) and a stretch.
  const dayPlan = [
    { day: 0, issueId: issues[0].id, slot: "must" as const, carried: 2, ord: 1 },
    { day: 0, issueId: issues[2].id, slot: "must" as const, carried: 0, ord: 2 },
    { day: 0, issueId: issues[21].id, slot: "stretch" as const, carried: 0, ord: 3 },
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
