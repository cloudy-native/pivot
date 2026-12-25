import { createMemo, createSignal, createStore, flush, reconcile, snapshot } from "solid-js";
import { lookForBuild, watchBuild } from "../data/build";
import { createRepository, liveCaller, onWaking, quietRepository } from "../data/backend";
import { TAB } from "../data/http";
import { startLive } from "../data/live";
import { keepOn } from "../data/push";
import { withLatency, type Repository } from "../data/repo";
import { retrying } from "../data/retry";
import { blockersByTask, buildsByTask, applyIssue, applyStage, pulse, todayIn, unmetChecks, withBadges } from "../data/rules";
import type {
  Artifact,
  Build,
  Comment,
  DayPlan,
  Issue,
  IssueDetail,
  IssuePatch,
  Milestone,
  NewBuild,
  NewIssue,
  NewProject,
  Place,
  PlanItem,
  ProfilePatch,
  Project,
  ProjectPatch,
  Ref,
  Review,
  Session,
  Track,
  User,
} from "../data/types";
import { isOpen } from "../data/types";
import { isGitHubPage, ROUTE_KEY } from "../routeKey";
import { clock } from "./clock";
import { focusNav } from "./focus";
import { animateChanges, trackReading } from "./motion";
import { hasDraft, keepTyping, trackTyping } from "./typing";
import { createHistory, offScreen, type Gate, type HistoryAction, type HistoryEntry } from "./history";

/**
 * App state: one normalized store loaded from the Repository, mutated
 * optimistically where it matters (issues, projects, Today) and after the
 * repository answers for the rest.
 */

const latency = Number(new URLSearchParams(location.search).get("latency") ?? 0);
/** True while Aurora resumes from auto-pause (first request after idle). */
export const [waking, setWaking] = createSignal(false);
onWaking(setWaking);
export const repo: Repository = withLatency(createRepository(), latency);

type Extras = Pick<IssueDetail, "comments" | "refs" | "artifacts" | "blocks" | "blockedBy" | "builds">;

interface DB {
  ready: boolean;
  me: string;
  projects: Record<string, Project>;
  users: Record<string, User>;
  tracks: Record<string, Track>;
  milestones: Record<string, Milestone>;
  places: Record<string, Place>;
  artifacts: Record<string, Artifact>;
  issues: Record<string, Issue>;
  /** Task id -> the tasks that must finish before it. */
  blockers: Record<string, string[]>;
  /** Task id -> the builds that must pass before it. */
  builds: Record<string, Build[]>;
  /** Loaded when a task opens. */
  details: Record<string, Extras>;
  sessions: Record<string, Session[]>;
  plan: DayPlan | null;
  /** Pull requests that wait for you. */
  reviews: Review[];
}

export const [db, setDb] = createStore<DB>({
  ready: false,
  me: "",
  projects: {},
  users: {},
  tracks: {},
  milestones: {},
  places: {},
  artifacts: {},
  issues: {},
  blockers: {},
  builds: {},
  details: {},
  sessions: {},
  plan: null,
  reviews: [],
});

const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

export async function load() {
  const s = await repo.load();
  seen = s.version ?? null;
  const plan = await repo.today();
  setDb((d) => {
    d.me = s.me;
    d.projects = byId(withBadges(s.projects));
    d.users = byId(s.users);
    d.tracks = byId(s.tracks);
    d.milestones = byId(s.milestones);
    d.places = byId(s.places);
    d.artifacts = byId(s.artifacts);
    d.issues = byId(s.issues);
    d.blockers = blockersByTask(s.blocks);
    d.builds = buildsByTask(s.builds);
    d.details = {};
    d.sessions = {};
    d.plan = plan;
    d.reviews = s.reviews ?? [];
    d.ready = true;
  });
}

// ---------- Live updates ----------

/** The version of what is on screen (see data/live.ts). */
let seen: number | null = null;
/** Writes started so far. A fetch that overlaps one may lack it. */
let writes = 0;
/** New whenever something was saved: an open history reads itself again. `live` if it was saved elsewhere. */
export const [savedAt, setSavedAt] = createSignal<{ live: boolean }>({ live: false });
const noteSaved = (live = false) => setSavedAt({ live });

/** Names a build of the app newer than the one in this tab, until you wave it away. */
export const [newBuild, setNewBuild] = createSignal<string | null>(null);
let refreshing: Promise<void> | null = null;
let stale = false;
/** Agents write in bursts: gather them, and leave a gap between fetches. */
const GATHER_MS = 300;
const GAP_MS = 2_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Follow changes made elsewhere: by agents, in other tabs, on other devices. Returns a function that stops. */
export function followChanges(): () => void {
  const call = liveCaller();
  if (!call) return () => {};
  const untrack = trackTyping();
  const unread = trackReading();
  let told = "";
  const unwatch = watchBuild((build) => {
    // Once for each build: waved away is waved away.
    if (build !== told) setNewBuild((told = build));
  });
  // A tab left open overnight still has yesterday's plan. Only once someone is there: no timer may wake the database.
  const returned = () => {
    if (document.visibilityState !== "hidden" && db.plan && db.plan.day !== todayIn(zone())) void refresh();
  };
  document.addEventListener("visibilitychange", returned);
  // What it finds comes back as a change, like anyone else's.
  const readGitHub = (when?: "news") => void quietRepository().github?.refresh(when).catch(() => {});
  readGitHub();
  const stop = startLive({
    call,
    onGitHub: () => readGitHub("news"),
    onVersion(v, from) {
      // This tab's own change, already on screen, with nothing missed before it.
      if (from === TAB && seen !== null && v === seen + 1) seen = v;
      // An old message can arrive late; a check that finds a lower number means the count started over.
      else if (from === null ? v !== seen : seen === null || v > seen) void refresh();
    },
  });
  return () => {
    stop();
    untrack();
    unread();
    unwatch();
    document.removeEventListener("visibilitychange", returned);
  };
}

/** Bring the app up to date with the server, keeping place, open task and unsaved typing. */
export function refresh(): Promise<void> {
  stale = true;
  return (refreshing ??= (async () => {
    try {
      while (stale) {
        await sleep(GATHER_MS);
        stale = false;
        if (!(await retrying(() => refreshOnce()))) stale = true;
        await sleep(GAP_MS);
      }
    } catch (e) {
      // Offline or asleep: the next version check tries again.
      console.warn("refresh failed", e);
    } finally {
      refreshing = null;
    }
  })());
}

/** You asked for a refresh, and it is on its way. */
export const [refreshingNow, setRefreshingNow] = createSignal(false);
/** Waking the database can take most of a minute. */
const NOW_MAX_MS = 60_000;
/** Long enough to see that something happened. */
const NOW_MIN_MS = 600;

/**
 * Refresh because the person asked: pull to refresh, or Refresh in the menu. Reloads if a newer version of the app is
 * out, else reads everything again. Unlike refresh(), it doesn't wait for more changes, shows the database waking, and
 * says so if it fails.
 */
export async function refreshNow() {
  if (refreshingNow()) return;
  setRefreshingNow(true);
  const until = Date.now() + NOW_MAX_MS;
  const shown = sleep(NOW_MIN_MS);
  const read = async () => {
    // Saves on their way go first: a reload would cut them off.
    while (pending() && Date.now() < until) await sleep(100);
    const build = await lookForBuild();
    if (build && !pending() && !hasDraft()) {
      location.reload();
      return true;
    }
    // Not over a note you haven't saved: the notice leaves it to you.
    if (build) setNewBuild(build);
    void quietRepository().github?.refresh().catch(() => {});
    while (Date.now() < until) {
      if (await refreshOnce(repo)) return true;
      await sleep(100);
    }
    return false;
  };
  try {
    if (!(await Promise.race([read(), sleep(NOW_MAX_MS).then(() => false)]))) throw new Error("timed out");
  } catch (e) {
    console.warn("refresh failed", e);
    toast("Couldn't refresh. Check your connection and try again.", undefined, true);
  }
  await shown;
  setRefreshingNow(false);
}

let lastRead: Promise<unknown> = Promise.resolve();
/** One read at a time, so an older answer never replaces a newer one. */
function refreshOnce(from?: Repository): Promise<boolean> {
  const read = () => readAll(from ?? quietRepository());
  const mine = lastRead.then(read, read);
  lastRead = mine;
  return mine;
}

/** False if a write got in the way: what was fetched may not have it. */
async function readAll(from: Repository): Promise<boolean> {
  if (pending()) return false;
  const before = writes;
  const open = openId();
  const about = (() => {
    const r = route();
    return r.view === "project" && r.tab === "about" ? r.id : null;
  })();
  const s = await from.load();
  const [plan, detail, sessions] = await Promise.all([
    from.today(),
    open && s.issues.some((i) => i.id === open) ? from.issueDetail(open).catch(() => null) : null,
    about && s.projects.some((p) => p.id === about) ? from.sessions(about).catch(() => null) : null,
  ]);
  if (writes !== before || pending()) return false;
  const old = snapshot(db) as DB;
  const next: DB = {
    ready: true,
    me: s.me,
    projects: byId(withBadges(s.projects)),
    users: byId(s.users),
    tracks: byId(s.tracks),
    milestones: byId(s.milestones),
    places: byId(s.places),
    artifacts: byId(s.artifacts),
    issues: byId(s.issues),
    blockers: blockersByTask(s.blocks),
    builds: buildsByTask(s.builds),
    details: detail && open ? { ...old.details, [open]: extras(detail) } : old.details,
    sessions: sessions && about ? { ...old.sessions, [about]: sessions } : old.sessions,
    plan,
    reviews: s.reviews ?? [],
  };
  animateChanges(old, next, () =>
    keepTyping(() => {
      setDb(reconcile(next, "id"));
      flush();
    }),
  );
  seen = s.version ?? null;
  noteSaved(true);
  const id = openId();
  if (id && !db.issues[id]) {
    setOpenId(null, "replace");
    toast(`${old.issues[id]?.key ?? "The open task"} was deleted`);
  }
  const r = route();
  if (r.view === "project" && !db.projects[r.id]) go({ view: "home" }, "replace");
  else writeUrlSoon("replace"); // A task's key may have changed.
  return true;
}

const extras = ({ comments, refs, artifacts, blocks, blockedBy, builds }: IssueDetail): Extras => ({ comments, refs, artifacts, blocks, blockedBy, builds });

// ---------- Navigation ----------

export type Route =
  | { view: "home" }
  | { view: "project"; id: string; tab: ProjectTab }
  | { view: "tasks" }
  | { view: "history" }
  | { view: "cost" }
  | { view: "ideas" }
  | { view: "shelf" }
  | { view: "settings" }
  | { view: "import" }
  | { view: "security" };

const savedRoute = (() => {
  // Back from GitHub: Settings takes it from here.
  if (isGitHubPage()) return { view: "settings" } as Route;
  try {
    const r = JSON.parse(localStorage.getItem(ROUTE_KEY) ?? "") as Route | { view: "site" };
    // Older versions had the docs inside the app; they are on the website now.
    return r.view === "site" ? null : r;
  } catch {
    return null;
  }
})();
const [routeRaw, setRouteRaw] = createSignal<Route>(savedRoute ?? { view: "home" });
export const route = routeRaw;
/** Show a screen. "replace" when the screen changed under you (a deleted project), so Back skips it. */
export function go(r: Route, mode: UrlMode = "push") {
  shown.route = r;
  setRouteRaw(r);
  localStorage.setItem(ROUTE_KEY, JSON.stringify(r));
  setCursor(null);
  writeUrlSoon(mode);
}
/** Settings, at the agent tokens. */
export function openAgentSettings() {
  go({ view: "settings" });
  // Let the view render first.
  setTimeout(() => document.getElementById("agents")?.scrollIntoView({ block: "start" }));
}
export type ProjectTab = "work" | "board" | "history" | "about";
/** The project tab last shown; switching projects keeps it. */
let lastTab: ProjectTab = savedRoute?.view === "project" ? savedRoute.tab : "work";
export const openProject = (id: string, tab?: ProjectTab) => {
  lastTab = tab ?? lastTab;
  go({ view: "project", id, tab: lastTab });
};
/** The project on screen, if any. */
export const current = () => {
  const r = route();
  return r.view === "project" ? db.projects[r.id] : undefined;
};

/** Sidebar drawer: open shows labels, closed shows icons and project badges. */
const NAV_KEY = "pivot.nav";
const [navOpenRaw, setNavOpenRaw] = createSignal(localStorage.getItem(NAV_KEY) !== "closed");
export const navOpen = navOpenRaw;
export function setNavOpen(open: boolean) {
  setNavOpenRaw(open);
  localStorage.setItem(NAV_KEY, open ? "open" : "closed");
}

/** Keyboard cursor (highlighted row/card). */
export const [cursor, setCursor] = createSignal<string | null>(null);
/** Task shown in the side panel. */
const [openIdRaw, setOpenIdRaw] = createSignal<string | null>(null);
export const openId = openIdRaw;
/** Open a task in the side panel, or close it. "replace" for stepping through tasks with j and k. */
export function setOpenId(id: string | null, mode: UrlMode = "push") {
  shown.open = id;
  setOpenIdRaw(id);
  writeUrlSoon(mode);
}
type ClosedState = Exclude<Milestone["state"], "open">;
export type Overlay =
  | { kind: "cmdk"; query?: string }
  | { kind: "create"; projectId?: string; trackId?: string | null; status?: Issue["status"] }
  | { kind: "newProject"; stage?: Project["stage"] }
  | { kind: "stage"; projectId: string; stage: Project["stage"] }
  | { kind: "help" }
  | { kind: "doneWarn"; issueId: string; patch: IssuePatch; undo?: string | false }
  | { kind: "drop"; issueId: string; patch: IssuePatch; undo?: string | false }
  | { kind: "closeMilestone"; milestoneId: string; state: ClosedState }
  | { kind: "offScreen"; action: HistoryAction; label: string; projectId: string; issueId?: string; proceed: () => void }
  | { kind: "pick"; field: "status" | "priority"; issueId: string };
export const [overlay, setOverlay] = createSignal<Overlay | null>(null);
export type PanelFocus = "summary" | "comment";
export const [panelFocus, setPanelFocus] = createSignal<PanelFocus | null>(null);

/** Close the open task and go back to its row. */
export function closePanel() {
  const id = openId();
  if (!id) return;
  setOpenId(null);
  flush();
  focusNav(id);
}

export function openIssue(id: string, focus: PanelFocus | null = null) {
  setCursor(id);
  setOpenId(id);
  setPanelFocus(focus);
}

/** A clicked notification names its task: in the address of a new tab, or in a message to an open one. Returns a function that stops. */
export function followNotifications(): () => void {
  if (repo.push) keepOn(repo.push).catch((e) => console.warn("notifications not renewed", e));
  const show = async (id: string) => {
    // It may be newer than what is on screen.
    if (!db.issues[id]) await refresh();
    const i = db.issues[id];
    if (!i) return void toast("That task isn't here any more");
    openProject(i.projectId, "work");
    openIssue(id);
  };
  const asked = new URLSearchParams(location.search).get("task");
  if (asked) {
    window.history.replaceState(window.history.state, "", location.pathname);
    void show(asked);
  }
  const heard = (e: MessageEvent) => {
    const id = (e.data as { openTask?: unknown } | null)?.openTask;
    if (typeof id === "string" && id) void show(id);
  };
  const sw = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  sw?.addEventListener("message", heard);
  return () => sw?.removeEventListener("message", heard);
}

// ---------- Addresses ----------
// Every screen and open task has a path: /, /tasks, /history, /cost, /ideas, /shelf, /settings, /import, /security,
// /p/KEY (tasks), /p/KEY/board, /p/KEY/history, /p/KEY/project, and /t/KEY-12 for a task. The browser's own history
// entry also keeps the exact route and open task, so Back returns to the screen the task was opened from.

export type UrlMode = "push" | "replace";
/** What is on screen now. Signals show a write only after Solid flushes, and the address must not lag behind. */
const shown: { route: Route; open: string | null } = { route: savedRoute ?? { view: "home" }, open: null };
const TAB_PATH: Record<ProjectTab, string> = { work: "", board: "/board", history: "/history", about: "/project" };
const PATH_TAB: Record<string, ProjectTab> = { "": "work", board: "board", history: "history", project: "about" };
const VIEWS = ["tasks", "history", "cost", "ideas", "shelf", "settings", "import", "security"] as const;

/** The address of a screen, with a task open on it or not. */
export function pathOf(r: Route, open: string | null): string {
  const i = open ? db.issues[open] : undefined;
  if (i) return `/t/${encodeURIComponent(i.key)}`;
  if (r.view === "project") {
    const p = db.projects[r.id];
    return p ? `/p/${encodeURIComponent(p.key)}${TAB_PATH[r.tab]}` : "/";
  }
  return r.view === "home" ? "/" : `/${r.view}`;
}

interface Spot {
  route: Route;
  open: string | null;
}

const sameKey = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** What an address shows, or null if nothing here has that key. Keys match in any case; old Jira keys still work. */
export function parsePath(path: string): Spot | null {
  const parts = path.split("/").filter(Boolean).map((x) => {
    try {
      return decodeURIComponent(x);
    } catch {
      return x;
    }
  });
  if (!parts.length) return { route: { view: "home" }, open: null };
  const [head, key, tab = ""] = parts;
  // Back from GitHub: app/GitHub.tsx has read the rest of the address.
  if (head === "github") return { route: { view: "settings" }, open: null };
  if (parts.length === 1 && (VIEWS as readonly string[]).includes(head)) return { route: { view: head as (typeof VIEWS)[number] }, open: null };
  if (head === "p" && key && parts.length <= 3 && tab in PATH_TAB) {
    const p = Object.values(db.projects).find((x) => sameKey(x.key, key));
    return p ? { route: { view: "project", id: p.id, tab: PATH_TAB[tab] }, open: null } : null;
  }
  if (head === "t" && key && parts.length === 2) {
    const all = Object.values(db.issues);
    const i = all.find((x) => sameKey(x.key, key)) ?? all.find((x) => x.aliases?.some((a) => sameKey(a, key)));
    return i ? { route: { view: "project", id: i.projectId, tab: "work" }, open: i.id } : null;
  }
  return null;
}

/** Set while Back or Forward puts a screen back, so that doesn't add a history entry of its own. */
let popping = false;
let urlMode: UrlMode | null = null;
let following = false;

/** Write the address once the current change is done: showing a task in a project is one step, not two. */
function writeUrlSoon(mode: UrlMode) {
  if (!following || popping) return;
  const first = urlMode === null;
  if (urlMode !== "push") urlMode = mode;
  if (first) queueMicrotask(writeUrl);
}

function writeUrl() {
  const mode = urlMode ?? "replace";
  urlMode = null;
  const state: Spot = { route: shown.route, open: shown.open };
  const path = pathOf(state.route, state.open);
  if (mode === "push" && location.pathname !== path) window.history.pushState(state, "", path);
  else window.history.replaceState(state, "", path + (location.pathname === path ? location.search : ""));
  document.title = titleOf(state);
}

const VIEW_TITLE: Record<Exclude<Route["view"], "project">, string> = {
  home: "Stephen",
  tasks: "Tasks",
  history: "History",
  cost: "Cost",
  ideas: "Ideas",
  shelf: "Shelf",
  settings: "Settings",
  import: "Import",
  security: "Security",
};
function titleOf({ route: r, open }: Spot) {
  const i = open ? db.issues[open] : undefined;
  const name = i ? `${i.key} ${i.summary}` : r.view === "project" ? db.projects[r.id]?.name : VIEW_TITLE[r.view];
  return !name || name === "Stephen" ? "Stephen" : `${name} · Stephen`;
}

function showPlace(p: Spot) {
  popping = true;
  try {
    shown.route = p.route;
    shown.open = p.open;
    setRouteRaw(p.route);
    localStorage.setItem(ROUTE_KEY, JSON.stringify(p.route));
    if (p.route.view === "project") lastTab = p.route.tab;
    setCursor(p.open);
    setOpenIdRaw(p.open);
  } finally {
    popping = false;
  }
  document.title = titleOf(p);
}

/** A place from a history entry, if what it names is still here. */
function stillHere(p: Spot | null): Spot | null {
  if (!p?.route?.view) return null;
  if (p.route.view === "project" && !db.projects[p.route.id]) return null;
  return { route: p.route, open: p.open && db.issues[p.open] ? p.open : null };
}

/**
 * Keep the address bar and the screen in step, after the first load. A bare "/" opens where you left off; any other
 * address opens what it names (also after signing in, since the address survives the sign-in page). Returns a function
 * that stops.
 */
export function followAddress(): () => void {
  following = true;
  if (location.pathname === "/") {
    if (!stillHere({ route: shown.route, open: null })) showPlace({ route: { view: "home" }, open: null });
    urlMode = "replace";
    writeUrl();
  } else {
    const p = parsePath(location.pathname);
    if (!p) toast("Nothing here has that address");
    showPlace(p ?? { route: { view: "home" }, open: null });
    urlMode = "replace";
    writeUrl();
  }
  const popped = (e: PopStateEvent) => {
    const p = stillHere(e.state as Spot | null) ?? parsePath(location.pathname);
    if (!p) toast("That isn't here any more");
    showPlace(p ?? { route: { view: "home" }, open: null });
    if (!p) {
      urlMode = "replace";
      writeUrl();
    }
  };
  window.addEventListener("popstate", popped);
  return () => {
    following = false;
    window.removeEventListener("popstate", popped);
  };
}

// ---------- Derived ----------

export const me = () => db.users[db.me];
const zone = () => me()?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Moves on at midnight by itself. */
export const today = createMemo(() => todayIn(zone(), new Date(clock())));
export const projects = createMemo(() => Object.values(db.projects).sort((a, b) => b.activeAt.localeCompare(a.activeAt)));
export const issues = createMemo(() => Object.values(db.issues).sort((a, b) => a.rank - b.rank));
export const home = createMemo(() =>
  pulse({ projects: projects(), issues: issues(), milestones: Object.values(db.milestones) }, today()),
);
export const projectIssues = (projectId: string) => issues().filter((i) => i.projectId === projectId);
export const projectTracks = (projectId: string) =>
  Object.values(db.tracks)
    .filter((t) => t.projectId === projectId)
    .sort((a, b) => a.order - b.order);
export const openCount = (projectId: string) => projectIssues(projectId).filter((i) => isOpen(i.status)).length;

// ---------- Sync status, toasts, undo ----------

export const [pending, setPending] = createSignal(0);
export interface Toast {
  id: number;
  text: string;
  undo?: () => void;
  error?: boolean;
}
export const [toasts, setToasts] = createSignal<Toast[]>([]);
let toastSeq = 0;
export function toast(text: string, undo?: () => void, error = false) {
  const id = ++toastSeq;
  setToasts((t) => [...t.slice(-2), { id, text, undo, error }]);
  setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 8000 : 5000);
}
export const dismissToast = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The element showing a task or project in the main list, if it is rendered. */
const navEl = (key: string) => document.querySelector(`main [data-nav="${CSS.escape(key)}"]`);

/** Bring a task into view after undo or redo touched it: its row if it has one, else the panel. */
function reveal(issueId: string) {
  // Let the view render the change (and any navigation) first.
  setTimeout(() => {
    if (!db.issues[issueId] || openId() === issueId) return;
    const el = navEl(issueId);
    if (!el) return openIssue(issueId);
    setCursor(issueId);
    el.scrollIntoView({ block: "nearest" });
  });
}

/** Undo and redo never change anything out of sight: ask, go to the project, then show the task. */
const gate: Gate = (action, entry, proceed) => {
  const at = entry.at;
  if (!at) return proceed();
  const { issueId } = at;
  // The task may have moved to another project since (a merge).
  const projectId = (issueId && db.issues[issueId]?.projectId) || at.projectId;
  if (!db.projects[projectId]) {
    history.forget(entry);
    return toast(`Can't ${action} "${entry.label}": its project is gone`, undefined, true);
  }
  const run = () => {
    proceed();
    if (issueId) reveal(issueId);
  };
  const screen = {
    projectId: current()?.id,
    shows: () => (issueId ? openId() === issueId || !!navEl(issueId) || (!!at.onToday && route().view === "home") : !!navEl(`p:${projectId}`)),
  };
  if (!offScreen({ projectId, issueId }, screen)) return run();
  setOverlay({
    kind: "offScreen",
    action,
    label: entry.label,
    projectId,
    issueId,
    proceed: () => {
      setOpenId(null);
      // Tasks show on the Tasks and Board tabs only.
      openProject(projectId, issueId && lastTab !== "board" ? "work" : undefined);
      run();
    },
  });
};

const history = createHistory((text) => toast(text), 50, gate);
export function pushUndo(label: string, at: HistoryEntry["at"], undo: () => void, showToast = false, redo?: () => void) {
  const entry = history.push({ label, at, undo, redo });
  if (showToast) toast(label, () => void history.undoEntry(entry));
}
export const undoLast = () => history.undo();
export const redoLast = () => history.redo();

function sync<T>(p: Promise<T>, revert: () => void, what: string): Promise<T | undefined> {
  writes++;
  setPending((n) => n + 1);
  return p
    .then((v) => (noteSaved(), v))
    .catch((e) => {
      revert();
      toast(`Couldn't ${what}: ${errText(e)}. Reverted.`, undefined, true);
      return undefined;
    })
    .finally(() => setPending((n) => n - 1));
}

/** Not optimistic: wait for the repository, then apply. */
async function call<T>(p: Promise<T>, what: string, read = false): Promise<T | undefined> {
  writes++;
  setPending((n) => n + 1);
  try {
    const v = await p;
    if (!read) noteSaved();
    return v;
  } catch (e) {
    toast(`Couldn't ${what}: ${errText(e)}`, undefined, true);
    return undefined;
  } finally {
    setPending((n) => n - 1);
  }
}

const now = () => new Date().toISOString();
const touch = (projectId: string) =>
  setDb((d) => void (d.projects[projectId] && (d.projects[projectId].activeAt = now())));

// ---------- Issues ----------

export function updateIssue(
  id: string,
  patch: IssuePatch,
  opts: { undo?: string | false; silent?: boolean; confirmed?: boolean } = {},
) {
  const cur = db.issues[id];
  if (!cur) return;
  const plain = snapshot(cur) as Issue;
  const r = applyIssue(plain, patch);
  if ("error" in r) {
    // Dropping needs a reason or a successor: ask for it.
    if (patch.status === "dropped") return void setOverlay({ kind: "drop", issueId: id, patch, undo: opts.undo });
    return void toast(r.error, undefined, true);
  }
  // Done with unmet Done-when checks: ask first, unless muted for the project.
  const next = r.next as Issue;
  if (
    !opts.confirmed &&
    next.status === "done" &&
    plain.status !== "done" &&
    !next.resolution &&
    unmetChecks(next).length &&
    db.projects[next.projectId]?.checkWarnings !== false
  )
    return void setOverlay({ kind: "doneWarn", issueId: id, patch, undo: opts.undo });
  const keys = Object.keys(r.next).filter((k) => JSON.stringify(r.next[k as keyof Issue]) !== JSON.stringify(plain[k as keyof Issue]));
  if (!keys.length) return Promise.resolve(plain);
  const prev = Object.fromEntries(keys.map((k) => [k, plain[k as keyof Issue]])) as IssuePatch;
  setDb((d) => void Object.assign(d.issues[id], r.next, { updatedAt: now() }));
  touch(cur.projectId);
  syncPlan(id);
  const label = opts.undo ?? `Updated ${cur.key}`;
  const revert = () => setDb((d) => void (d.issues[id] && Object.assign(d.issues[id], prev)));
  if (label !== false)
    pushUndo(
      label,
      { projectId: cur.projectId, issueId: id },
      () => updateIssue(id, prev, { undo: false, confirmed: true }),
      !opts.silent,
      () => updateIssue(id, patch, { undo: false, confirmed: true }),
    );
  // An answer also leaves a note: show it if the task is open.
  const saved = repo.updateIssue(id, patch).then((v) => (patch.answered && openId() === id && void loadDetail(id), v));
  return sync(saved, revert, `update ${cur.key}`);
}

/** Answer a step an agent handed over: the task is ready again, and the next session sees the answer. */
export function answerStep(id: string, answer: string) {
  const i = db.issues[id];
  if (!i) return;
  return updateIssue(id, { status: "ready", answered: { step: i.needsStep ?? "", answer, at: now() } }, { undo: `Answered ${i.key}` });
}

export const markDone = (i: Issue) => updateIssue(i.id, { status: "done" }, { undo: `${i.key} → Done` });

/** Optimistic create; the key is provisional until the repository answers. */
export function createIssue(input: NewIssue, opts: { undo?: boolean } = {}): Issue | null {
  const project = db.projects[input.projectId];
  if (!project) return null;
  const id = crypto.randomUUID();
  const key = `${project.key}-${project.nextNumber}`;
  const t = now();
  const optimistic: Issue = {
    type: "task",
    description: "",
    status: "ready",
    priority: "medium",
    assigneeId: null,
    reporterId: db.me,
    trackId: null,
    milestoneId: null,
    needsWhere: null,
    needsStep: "",
    needsChoices: [],
    answered: null,
    doneWhen: [],
    resolution: "",
    supersededBy: null,
    labels: [],
    rank: Date.now(),
    ...input,
    id,
    key,
    createdAt: t,
    updatedAt: t,
  };
  const r = applyIssue(null, optimistic);
  if ("error" in r) {
    toast(r.error, undefined, true);
    return null;
  }
  setDb((d) => {
    d.issues[id] = optimistic;
    d.projects[project.id].nextNumber++;
    d.projects[project.id].activeAt = t;
  });
  if (opts.undo !== false) {
    let restore: (() => void) | undefined;
    pushUndo(`Created ${key}`, { projectId: project.id, issueId: id }, () => void (restore = removeIssue(id)), true, () => restore?.());
  }
  void sync(
    repo.createIssue({ ...input, id }).then((saved) => {
      if (saved.key !== key) setDb((d) => void (d.issues[id] && (d.issues[id].key = saved.key)));
    }),
    () =>
      setDb((d) => {
        delete d.issues[id];
      }),
    `create ${key}`,
  );
  return optimistic;
}

export function deleteIssue(id: string) {
  const cur = db.issues[id];
  if (!cur) return;
  const onToday = inToday(id);
  let restore = removeIssue(id);
  if (restore) pushUndo(`Deleted ${cur.key}`, { projectId: cur.projectId, issueId: id, onToday }, () => restore?.(), true, () => void (restore = removeIssue(id)));
}

function removeIssue(id: string): (() => void) | undefined {
  const cur = db.issues[id];
  if (!cur) return;
  const plain = JSON.parse(JSON.stringify(snapshot(cur))) as Issue;
  const day = db.plan?.day;
  const at = db.plan?.items.findIndex((x) => x.issueId === id) ?? -1;
  const planned = at >= 0 ? { ...(snapshot(db.plan!.items[at]) as PlanItem) } : undefined;
  /** Back in the store, and on Today where it was. */
  const putBack = () =>
    setDb((d) => {
      d.issues[id] = plain;
      if (planned && d.plan?.day === day && !d.plan!.items.some((x) => x.issueId === id)) d.plan!.items.splice(at, 0, planned);
    });
  drop(id);
  if (openId() === id) setOpenId(null, "replace");
  // A redo waits for the undo before it.
  const deleted = sync((restoring.get(id) ?? Promise.resolve()).then(() => repo.deleteIssue(id)).then(() => true), putBack, `delete ${plain.key}`);
  return () => {
    putBack();
    // After the delete, or the restore could overtake it. A failed delete left nothing to restore.
    const back: Promise<unknown> = deleted.then((ok) => (ok ? sync(repo.restoreIssue(plain), () => drop(id), `restore ${plain.key}`) : undefined));
    restoring.set(id, back);
    void back.finally(() => restoring.get(id) === back && restoring.delete(id));
  };
}

/** Take a task out of the store and off Today. */
const drop = (id: string) =>
  setDb((d) => {
    delete d.issues[id];
    if (d.plan) d.plan.items = d.plan.items.filter((x) => x.issueId !== id);
  });
/** Tasks on their way back from the trash: their details can't load before that. */
const restoring = new Map<string, Promise<unknown>>();

export async function loadDetail(id: string) {
  await restoring.get(id);
  const d = await call(repo.issueDetail(id), "load the task", true);
  if (!d) return;
  setDb((s) => void (s.details[id] = extras(d)));
}

export function addComment(issueId: string, body: string) {
  const tmp: Comment = { id: crypto.randomUUID(), issueId, authorId: db.me, body, kind: "note", sessionId: null, createdAt: now() };
  const list = (f: (c: Comment[]) => Comment[]) =>
    setDb((d) => void (d.details[issueId] && (d.details[issueId].comments = f(d.details[issueId].comments))));
  list((c) => [...c, tmp]);
  setDb((d) => void (d.issues[issueId] && (d.issues[issueId].updatedAt = tmp.createdAt)));
  return sync(
    repo.addComment(issueId, body).then((saved) => list((c) => c.map((x) => (x.id === tmp.id ? saved : x)))),
    () => list((c) => c.filter((x) => x.id !== tmp.id)),
    "add the note",
  );
}

export async function addRef(issueId: string, url: string, title = ""): Promise<boolean> {
  if (!(await call(repo.addRef(issueId, { url, title }), "add the link"))) return false;
  await loadDetail(issueId);
  return true;
}

/** Remove a link; undo adds it back. */
export async function removeRef(issueId: string, ref: Ref) {
  const { kind, url, title, sessionId } = ref;
  const remove = async (r: Ref | undefined) => {
    if (!r || !(await call(repo.removeRef(issueId, r.id).then(() => true), "remove the link"))) return false;
    await loadDetail(issueId);
    return true;
  };
  const add = async () => {
    const saved = await call(repo.addRef(issueId, { kind, url, title, sessionId }), "add the link");
    if (saved) await loadDetail(issueId);
    return saved;
  };
  if (!(await remove(ref))) return;
  const i = db.issues[issueId];
  if (!i) return;
  let back: Promise<Ref | undefined> | undefined;
  pushUndo(`Removed a link from ${i.key}`, { projectId: i.projectId, issueId }, () => void (back = add()), true, () => void back?.then(remove));
}

export async function setBlock(from: string, to: string, on: boolean): Promise<boolean> {
  if ((await call(repo.setBlock(from, to, on).then(() => true), "change the block")) === undefined) return false;
  setDb((d) => {
    const others = (d.blockers[to] ?? []).filter((id) => id !== from);
    d.blockers[to] = on ? [...others, from] : others;
  });
  await Promise.all([loadDetail(from), loadDetail(to)]);
  return true;
}

/** Make a task wait for a build. If it has failed already, the task may have moved. */
export async function addBuild(issueId: string, build: NewBuild): Promise<boolean> {
  if (!(await call(repo.addBuild(issueId, build), "add the build"))) return false;
  await refresh();
  return true;
}

/** Whether builds can be waited for: without a GitHub connection the server refuses them. */
export const seesBuilds = async () => !!(await repo.github?.status().catch(() => null))?.connection;

export async function removeBuild(issueId: string, buildId: string) {
  if (await call(repo.removeBuild(issueId, buildId).then(() => true), "remove the build")) await refresh();
}

// ---------- Projects ----------

export async function createProject(input: NewProject) {
  const p = await call(repo.createProject(input), `create ${input.name}`);
  if (p) setDb((d) => void (d.projects[p.id] = p));
  return p;
}

/** Optimistic, with the same stage rules as the server. */
export function updateProject(id: string, patch: ProjectPatch, label?: string) {
  const cur = db.projects[id];
  if (!cur) return;
  const plain = snapshot(cur) as Project;
  const r = applyStage(plain, patch);
  if ("error" in r) return void toast(r.error, undefined, true);
  setDb((d) => void Object.assign(d.projects[id], r.next));
  const revert = () => setDb((d) => void (d.projects[id] && Object.assign(d.projects[id], plain)));
  if (label)
    pushUndo(label, { projectId: id }, () => updateProject(id, { stage: plain.stage, stageNote: plain.stageNote, wakeOn: plain.wakeOn }), true);
  return sync(
    repo.updateProject(id, patch).then((saved) => setDb((d) => void (d.projects[id] && Object.assign(d.projects[id], saved)))),
    revert,
    `update ${cur.name}`,
  );
}

export async function deleteProject(id: string) {
  const name = db.projects[id]?.name;
  if ((await call(repo.deleteProject(id).then(() => true), `delete ${name}`)) === undefined) return;
  go({ view: "home" });
  await load();
  toast(`Deleted ${name}`);
}

export async function mergeProject(src: string, dst: string) {
  const name = db.projects[src]?.name;
  if (!(await call(repo.mergeProject(src, dst), `merge ${name}`))) return;
  await load();
  openProject(dst);
  toast(`Merged ${name} into ${db.projects[dst]?.name}`);
}

export async function loadSessions(projectId: string) {
  const list = await call(repo.sessions(projectId), "load sessions", true);
  if (list) setDb((d) => void (d.sessions[projectId] = list));
}

// ---------- Tracks, milestones, places, artifacts ----------

type Coll = "tracks" | "milestones" | "places" | "artifacts";
async function saved<T extends { id: string }>(coll: Coll, p: Promise<T>, what: string) {
  const row = await call(p, what);
  // The next field may be half typed by the time this one is saved.
  if (row)
    keepTyping(() => {
      setDb((d) => void ((d[coll] as unknown as Record<string, T>)[row.id] = row));
      flush();
    });
  return row;
}
async function dropped(coll: Coll, p: Promise<void>, id: string, what: string) {
  if ((await call(p.then(() => true), what)) !== undefined) setDb((d) => void delete d[coll][id]);
}

export const createTrack = (projectId: string, name: string) => saved("tracks", repo.createTrack({ projectId, name }), "add the track");
export const updateTrack = (id: string, patch: Parameters<Repository["updateTrack"]>[1]) =>
  saved("tracks", repo.updateTrack(id, patch), "update the track");
export const createMilestone = (projectId: string, name: string, due: string | null) =>
  saved("milestones", repo.createMilestone({ projectId, name, due }), "add the milestone");
export const updateMilestone = (id: string, patch: Parameters<Repository["updateMilestone"]>[1]) =>
  saved("milestones", repo.updateMilestone(id, patch), "update the milestone");

/** Closes a milestone. Open tasks in it need a place first, so it asks for one; with none it closes at once. */
export function closeMilestone(id: string, state: ClosedState = "done") {
  if (projectIssues(db.milestones[id]?.projectId ?? "").some((i) => i.milestoneId === id && isOpen(i.status))) return void setOverlay({ kind: "closeMilestone", milestoneId: id, state });
  void placeAndClose(id, state, {});
}

/** Changes its open tasks as `places` says, by task id, then closes the milestone. One step to undo. */
export async function placeAndClose(id: string, state: ClosedState, places: Record<string, IssuePatch>) {
  const m = db.milestones[id];
  if (!m) return;
  const { name, projectId } = m;
  const before: Record<string, IssuePatch> = {};
  for (const [task, patch] of Object.entries(places)) {
    const plain = db.issues[task] && (snapshot(db.issues[task]) as Issue);
    const r = plain && applyIssue(plain, patch);
    if (!r || "error" in r) continue;
    const keys = (Object.keys(r.next) as (keyof Issue)[]).filter((k) => JSON.stringify(r.next[k]) !== JSON.stringify(plain[k]));
    before[task] = Object.fromEntries(keys.map((k) => [k, plain[k]])) as IssuePatch;
  }
  const move = (to: Record<string, IssuePatch>) => Promise.all(Object.entries(to).map(([task, patch]) => updateIssue(task, patch, { undo: false, confirmed: true })));
  // A task that couldn't move has said so: the milestone stays open.
  if ((await move(places)).some((x) => !x)) return;
  if (!(await updateMilestone(id, { state }))) return;
  pushUndo(
    `${name} ${state === "done" ? "reached" : "dropped"}`,
    { projectId },
    () => void updateMilestone(id, { state: "open" }).then(() => move(before)),
    true,
    () => void move(places).then(() => updateMilestone(id, { state })),
  );
}
export const createPlace = (input: Parameters<Repository["createPlace"]>[0]) => saved("places", repo.createPlace(input), "add the place");
export const updatePlace = (id: string, patch: Parameters<Repository["updatePlace"]>[1]) =>
  saved("places", repo.updatePlace(id, patch), "update the place");
export const deletePlace = (id: string) => dropped("places", repo.deletePlace(id), id, "remove the place");
export const createArtifact = (input: Parameters<Repository["createArtifact"]>[0]) =>
  saved("artifacts", repo.createArtifact(input), "add the artifact");
export const updateArtifact = (id: string, patch: Parameters<Repository["updateArtifact"]>[1]) =>
  saved("artifacts", repo.updateArtifact(id, patch), "update the artifact");
export const deleteArtifact = (id: string) => dropped("artifacts", repo.deleteArtifact(id), id, "remove the artifact");

// ---------- Today ----------

/** Keep a plan item's status and summary in step with its task. */
function syncPlan(issueId: string) {
  const i = db.issues[issueId];
  setDb((d) => {
    const it = d.plan?.items.find((x) => x.issueId === issueId);
    if (it && i) Object.assign(it, { status: i.status, summary: i.summary, key: i.key });
  });
}

export function setToday(items: PlanItem[]) {
  const prev = snapshot(db.plan);
  setDb((d) => void (d.plan = { day: d.plan?.day ?? today(), items }));
  return sync(
    repo.setToday(items.map(({ issueId, slot }) => ({ issueId, slot }))).then((p) => setDb((d) => void (d.plan = p))),
    () => setDb((d) => void (d.plan = prev)),
    "save Today",
  );
}

export function planToggle(issueId: string, slot: PlanItem["slot"] = "must") {
  const items = [...(snapshot(db.plan)?.items ?? [])];
  const at = items.findIndex((x) => x.issueId === issueId);
  if (at >= 0) items.splice(at, 1);
  else {
    const i = db.issues[issueId];
    if (!i) return;
    items.push({ issueId, slot, carried: 0, key: i.key, summary: i.summary, status: i.status, projectId: i.projectId });
  }
  return setToday(items);
}
export const inToday = (issueId: string) => !!db.plan?.items.some((x) => x.issueId === issueId);

// ---------- Profile, demo ----------

export function updateProfile(patch: ProfilePatch) {
  const cur = db.users[db.me];
  if (!cur) return;
  const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, snapshot(cur)[k as keyof User]])) as ProfilePatch;
  setDb((d) => void Object.assign(d.users[d.me], patch));
  return sync(repo.updateProfile(patch), () => setDb((d) => void Object.assign(d.users[d.me], prev)), "save your preferences");
}

export async function addDemo() {
  if (!(await call(repo.addDemo().then(() => true), "add the demo projects"))) return;
  await load();
}

export async function removeDemo() {
  if (!(await call(repo.removeDemo().then(() => true), "remove the demo projects"))) return;
  setOpenId(null);
  setCursor(null);
  if (current()?.demo) go({ view: "home" });
  await load();
  toast("Removed the demo projects");
}

export async function resetDemo() {
  await repo.reset();
  setOpenId(null);
  setCursor(null);
  history.clear();
  go({ view: "home" });
  await load();
  toast("Demo data reset");
}

/** Rank that sorts between two neighbours (either may be missing). */
export { rankBetween } from "./order";
