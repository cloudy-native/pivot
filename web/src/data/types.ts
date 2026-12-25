import type { PersonaId } from "./personas";

/**
 * Domain types shared by the UI and every Repository implementation.
 *
 * Stephen's model: Project (with a lifecycle stage) > Track (optional grouping)
 * > Task or Bug, plus Milestones. Places say where a project's work lives;
 * Artifacts are outputs worth finding again.
 */

export type IssueType = "task" | "bug";
export type Status = "later" | "ready" | "doing" | "needs_you" | "verify" | "done" | "dropped";
export type Priority = "highest" | "high" | "medium" | "low" | "lowest";
export type Stage = "spark" | "exploring" | "building" | "shipped" | "paused" | "abandoned" | "retired";
export type TrackState = "active" | "done" | "dropped" | "superseded";
export type PlaceKind = "local" | "git" | "synced" | "cloud" | "site" | "app" | "other";
export type ArtifactKind = "build" | "release" | "doc" | "video" | "image" | "site" | "dataset" | "model" | "other";
export type ArtifactStatus = "draft" | "final" | "published" | "superseded";

export const STATUSES: Status[] = ["later", "ready", "doing", "needs_you", "verify", "done", "dropped"];
/** The flow shown as board columns (Later and Dropped sit apart). */
export const FLOW: Status[] = ["ready", "doing", "needs_you", "verify", "done"];
export const STATUS_LABEL: Record<Status, string> = {
  later: "Later",
  ready: "Ready",
  doing: "Doing",
  needs_you: "Needs you",
  verify: "Verify",
  done: "Done",
  dropped: "Dropped",
};
export const OPEN: Status[] = ["later", "ready", "doing", "needs_you", "verify"];
export const isOpen = (s: Status) => s !== "done" && s !== "dropped";

export const STAGES: Stage[] = ["spark", "exploring", "building", "shipped", "paused", "abandoned", "retired"];
export const ACTIVE_STAGES: Stage[] = ["exploring", "building", "shipped"];
/** Set aside: their tasks stay out of Needs you and Verify until the project comes back (SHELVED on the server). */
export const SHELVED_STAGES: Stage[] = ["paused", "abandoned", "retired"];
export const STAGE_LABEL: Record<Stage, string> = {
  spark: "Spark",
  exploring: "Exploring",
  building: "Building",
  shipped: "Shipped",
  paused: "Paused",
  abandoned: "Abandoned",
  retired: "Retired",
};
export const STAGE_HINT: Record<Stage, string> = {
  spark: "Just an idea. Lives on the Ideas shelf.",
  exploring: "Spikes and prototypes.",
  building: "Real work: tracks, milestones, Today.",
  shipped: "Out in the world and iterating.",
  paused: "Hidden until its wake date or condition.",
  abandoned: "Let go, with a reason. Revivable.",
  retired: "Finished on purpose. Read-only.",
};

export const PRIORITIES: Priority[] = ["highest", "high", "medium", "low", "lowest"];
export const TYPES: IssueType[] = ["task", "bug"];
export const PLACE_KINDS: PlaceKind[] = ["local", "git", "synced", "cloud", "site", "app", "other"];
export const PLACE_LABEL: Record<PlaceKind, string> = {
  local: "Local folder",
  git: "Git remote",
  synced: "Synced folder",
  cloud: "Cloud storage",
  site: "Live site",
  app: "Web app",
  other: "Other",
};
export const ARTIFACT_KINDS: ArtifactKind[] = ["build", "release", "doc", "video", "image", "site", "dataset", "model", "other"];

export interface User {
  id: string;
  name: string;
  initials: string;
  color: string;
  /** Free text the AI reads when ranking and assigning work. */
  priorities: string;
  workStyle: string;
  persona: PersonaId | null;
  /** IANA zone: decides what "today" is. */
  timeZone: string;
}

/** Preferences a member may change on their own profile. */
export type ProfilePatch = Partial<Pick<User, "priorities" | "workStyle" | "persona" | "timeZone">>;

export interface Project {
  id: string;
  key: string;
  /** Two-character badge shown everywhere for the project; unique. */
  short: string;
  /** Badge background, #rrggbb. */
  color: string;
  name: string;
  /** Next task number to allocate (server-owned). */
  nextNumber: number;
  stage: Stage;
  /** Why it is paused or abandoned, or what it waits for. */
  stageNote: string;
  stageAt: string;
  /** A paused project comes back on this day (YYYY-MM-DD). */
  wakeOn: string | null;
  /** Idle window in days: the standup flags the project after this. */
  idleDays: number;
  brief: string;
  /** Standing instructions every agent session reads first. */
  rules: string;
  createdAt: string;
  /** Last write to anything in the project. */
  activeAt: string;
  /** Warn when a task is marked Done with Done-when checks that lack evidence. */
  checkWarnings: boolean;
  /** Needs you steps here send notifications. */
  notify: boolean;
  /** Example data the person asked for; removable in one step. */
  demo: boolean;
}

export type ProjectPatch = Partial<
  Pick<Project, "name" | "short" | "color" | "stage" | "stageNote" | "wakeOn" | "idleDays" | "brief" | "rules" | "checkWarnings" | "notify">
>;
export type NewProject = Partial<Pick<Project, "key" | "short" | "color" | "stage" | "stageNote" | "brief" | "rules" | "idleDays">> & {
  id?: string;
  name: string;
};

export interface Track {
  id: string;
  projectId: string;
  name: string;
  description: string;
  state: TrackState;
  supersededBy: string | null;
  order: number;
}

export interface Milestone {
  id: string;
  projectId: string;
  name: string;
  /** What done looks like. */
  description: string;
  /** YYYY-MM-DD */
  due: string | null;
  state: "open" | "done" | "dropped";
  /** When it was reached or dropped. Null while open, and for those closed before Stephen kept it. */
  closedAt: string | null;
  /** Its release on GitHub, once that is out. */
  release?: { tag: string; url: string };
}

export interface Place {
  id: string;
  projectId: string;
  kind: PlaceKind;
  location: string;
  description: string;
  /** Device name -> path there. */
  paths: Record<string, string>;
  /** A GitHub repository's "owner/repo", by the name it has now. */
  repo?: string;
}

export interface Artifact {
  id: string;
  projectId: string;
  issueId: string | null;
  sessionId: string | null;
  placeId: string | null;
  milestoneId: string | null;
  name: string;
  kind: ArtifactKind;
  location: string;
  description: string;
  status: ArtifactStatus;
  expiresAt: string | null;
  createdAt: string;
}

export interface DoneCheck {
  text: string;
  /** A link, test run or note. The check is met when this is set. */
  evidence: string | null;
}

export interface Issue {
  id: string;
  projectId: string;
  key: string;
  type: IssueType;
  summary: string;
  description: string;
  status: Status;
  priority: Priority;
  assigneeId: string | null;
  reporterId: string;
  trackId: string | null;
  milestoneId: string | null;
  /** For needs_you: where the human step happens ("Windows laptop"). */
  needsWhere: string | null;
  /** For needs_you: what the human must do, or the question to decide. */
  needsStep: string;
  /** Answers an agent offered for a decision. */
  needsChoices: string[];
  /** The human's reply to the step, until an agent picks the task up again. */
  answered: { step: string; answer: string; at: string } | null;
  doneWhen: DoneCheck[];
  /** Why it was dropped, or why it is Done with unmet checks. */
  resolution: string;
  supersededBy: string | null;
  labels: string[];
  /** Ordering within its track. Lower is higher. */
  rank: number;
  createdAt: string;
  updatedAt: string;
  /** Where an imported issue came from (read-only reference). */
  external?: { source: "jira" | "github" | "linear"; key: string; url: string; attachments: number };
  /** Earlier keys (a re-keyed import's Jira key); they still find the task. */
  aliases?: string[];
}

export interface Comment {
  id: string;
  issueId: string;
  authorId: string;
  body: string;
  /** note: written by a person. log: an agent's work-log entry. */
  kind: "note" | "log";
  sessionId: string | null;
  createdAt: string;
}

export interface Ref {
  id: string;
  issueId: string;
  kind: "pr" | "commit" | "branch" | "doc" | "deploy" | "url";
  url: string;
  title: string;
  sessionId: string | null;
  createdAt: string;
  /** A pull request on a connected GitHub. */
  pr?: PrStatus;
}

export type Checks = "none" | "running" | "passed" | "failed";
export interface PrStatus {
  state: "draft" | "open" | "merged" | "closed";
  checks: Checks;
  /** Unresolved review threads, if any. */
  threads?: number;
}

/** An open pull request that waits for you: to review, to answer its reviewers, or to merge. */
export interface Review {
  url: string;
  title: string;
  checks: Checks;
  /** Unresolved review threads, if any. */
  threads?: number;
  projectId: string | null;
  /** Keys of the tasks it is on. */
  tasks: string[];
}

/** The workspace's GitHub connection, for Settings. */
export interface GitHubConnection {
  /** The app's name in its GitHub address. */
  slug: string;
  owner: string;
  login: string;
  installed: boolean;
  /** Permissions the app was made without, by GitHub's names for them. */
  lacks: string[];
  error: string | null;
  readAt: string | null;
  connectedAt: string;
  /** How many repositories your projects have on GitHub. */
  repos: number;
}

export interface Session {
  id: string;
  projectId: string | null;
  memberId: string;
  agent: string;
  model: string;
  repo: string;
  branch: string;
  device: string;
  summary: string;
  costUsd: number | null;
  startedAt: string;
  endedAt: string | null;
}

export interface IssueLinkRef {
  id: string;
  key: string;
  summary: string;
  status: Status;
}

/** A GitHub Actions workflow a task waits for. */
export interface Build {
  id: string;
  issueId: string;
  /** "release.yml on v1.4.0" */
  name: string;
  /** owner/repo */
  repository: string;
  /** Its file; empty for one exact run. */
  workflow: string;
  kind: "commit" | "ref" | "run";
  target: string;
  /** unseen: Stephen can't read it on GitHub. */
  state: "waiting" | "running" | "passed" | "failed" | "unseen";
  /** The job that failed. */
  job: string;
  /** The run, or the workflow until there is one. */
  url: string;
}

/** `workflow` is a file, or the address of a workflow or a run; `ref` a branch, tag or commit. */
export interface NewBuild {
  workflow: string;
  ref: string;
  /** "owner/repo", if the project has more than one. */
  repository?: string;
}

/** An issue with everything around it (the task panel). */
export interface IssueDetail extends Issue {
  comments: Comment[];
  refs: Ref[];
  artifacts: Artifact[];
  blocks: IssueLinkRef[];
  blockedBy: IssueLinkRef[];
  /** Absent offline. */
  builds?: Build[];
}

/** Fields a client may change on an issue. */
export type IssuePatch = Partial<
  Pick<
    Issue,
    | "type"
    | "summary"
    | "description"
    | "status"
    | "priority"
    | "assigneeId"
    | "projectId"
    | "trackId"
    | "milestoneId"
    | "needsWhere"
    | "needsStep"
    | "needsChoices"
    | "answered"
    | "doneWhen"
    | "resolution"
    | "supersededBy"
    | "labels"
    | "rank"
  >
>;

export type NewIssue = IssuePatch & Pick<Issue, "summary"> & { id?: string; projectId: string };

export interface PlanItem {
  issueId: string;
  slot: "must" | "stretch";
  carried: number;
  key: string;
  summary: string;
  status: Status;
  projectId: string;
}

export interface DayPlan {
  day: string;
  items: PlanItem[];
}

/** `from` blocks `to`. */
export interface Block {
  from: string;
  to: string;
}

export interface Snapshot {
  me: string;
  projects: Project[];
  users: User[];
  tracks: Track[];
  milestones: Milestone[];
  places: Place[];
  artifacts: Artifact[];
  issues: Issue[];
  /** Which task (from) must finish before which (to). An older server leaves it out. */
  blocks?: Block[];
  /** Those of open tasks, passed ones too, and any that hasn't passed. Absent offline. */
  builds?: Build[];
  /** Absent offline. */
  reviews?: Review[];
  /** How many changes this includes (live updates); absent offline. */
  version?: number | null;
}

export interface Token {
  id: string;
  name: string;
  scope: "read" | "write";
  createdAt: string;
  lastUsedAt?: string | null;
  /** Came from an app's sign-in (OAuth), not made here. */
  signedIn?: boolean;
  /** Only in the response that created it. */
  token?: string;
}

/** One entry in the history: what changed, when, and who did it. */
export interface Change {
  id: string;
  at: string;
  memberId: string | null;
  /** app: a person here. agent: over MCP. import: a Jira import. system: Stephen itself. github: a merge there. */
  via: "app" | "agent" | "import" | "system" | "github";
  agent: string;
  sessionId: string | null;
  kind: "project" | "task" | "track" | "milestone" | "place" | "artifact" | "note" | "log" | "link" | "block" | "build" | "token" | "import";
  action: "created" | "changed" | "deleted" | "restored" | "merged" | "revoked" | "imported";
  projectId: string | null;
  fromProjectId: string | null;
  issueId: string | null;
  itemId: string | null;
  /** The task's or project's key at the time. */
  key: string;
  title: string;
  /** The title of the task it belongs to, when the entry is about something else (a note, a link). */
  task?: string | null;
  /** Names, not ids; long texts are cut in lists and whole in an export. */
  fields: { field: string; from: unknown; to: unknown }[];
}

/** Kinds of change to ask for; the counts in HistorySummary are the same ones. */
export type HistoryKind = "finished" | "builds" | "waiting" | "stopped";

export interface ChangeQuery {
  project?: string;
  issue?: string;
  kind?: HistoryKind;
  /** "monday", "yesterday", "7d", a date or an ISO time. */
  since?: string;
  before?: string;
  limit?: number;
}

export interface ChangePage {
  changes: Change[];
  /** The next page's `before`, or null at the end. */
  next: string | null;
  /** When the history starts, or null while it is empty. */
  recordedFrom: string | null;
}

/** A session, or a run of changes made outside one: yours in the app, an import's. */
export interface HistoryItem {
  id: string;
  type: "session" | "human" | "agent" | "import" | "system" | "github";
  projectId: string | null;
  memberId: string | null;
  agent: string;
  summary: string;
  /** stopped: it went quiet, or was closed, without wrapping up. */
  state: "wrapped" | "running" | "stopped";
  /** What the agent said it cost; null when it didn't say, or wasn't a session. */
  costUsd: number | null;
  startedAt: string;
  lastAt: string;
  /** How many changes it made; `changes` has the latest ones, oldest first. */
  total: number;
  changes: Change[];
}

/** A task's stay in Needs you. */
export interface Wait {
  key: string;
  title: string;
  issueId: string;
  projectId: string;
  since: string;
  /** When it was answered, or null while it still waits. */
  until: string | null;
}

/** What happened since `since`. Waiting counts everything that waits now. */
export interface HistorySummary extends Record<HistoryKind, number> {
  since: string;
  changes: number;
}

export interface HistoryPage {
  items: HistoryItem[];
  next: string | null;
  waits: Wait[];
  /** On the first page. */
  summary?: HistorySummary;
  /** When the person last had History open, before this visit. */
  lastLooked: string | null;
  recordedFrom: string | null;
}

/** What sessions cost, by project and by the week they started in. */
export interface CostPage {
  /** Mondays (YYYY-MM-DD), this week first. */
  weeks: string[];
  /** `said` of `sessions` reported a cost; `usd` is their sum, or null if none did. */
  costs: { projectId: string | null; week: string; usd: number | null; said: number; sessions: number }[];
}

export const EXPORT_PARTS = ["projects", "tracks", "milestones", "tasks", "notes", "links", "places", "artifacts", "sessions", "history"] as const;
export type ExportPart = (typeof EXPORT_PARTS)[number];
export interface ExportPage {
  items: unknown[];
  /** The next page's `after`, or null at the end. */
  next: string | null;
}
