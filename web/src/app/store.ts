import { createMemo, createSignal, createStore, snapshot } from "solid-js";
import { createRepository, onWaking } from "../data/backend";
import { withLatency, type Repository } from "../data/repo";
import { hierarchyError } from "../data/hierarchy";
import type { Comment, Issue, IssuePatch, IssueType, NewIssue, ProfilePatch, Project, Sprint, User } from "../data/types";
import { applyFilters, type Chip } from "./filters";
import { createHistory } from "./history";

/**
 * App state: one normalized store loaded from the Repository, mutated
 * optimistically (store first, repository second, revert on failure).
 */

const latency = Number(new URLSearchParams(location.search).get("latency") ?? 0);
/** True while Aurora resumes from auto-pause (first request after idle). */
export const [waking, setWaking] = createSignal(false);
onWaking(setWaking);
export const repo: Repository = withLatency(createRepository(), latency);

interface DB {
  ready: boolean;
  me: string;
  project: Project | null;
  projects: Project[];
  users: Record<string, User>;
  sprints: Record<string, Sprint>;
  issues: Record<string, Issue>;
  comments: Record<string, Comment[]>;
}

export const [db, setDb] = createStore<DB>({
  ready: false,
  me: "u1",
  project: null,
  projects: [],
  users: {},
  sprints: {},
  issues: {},
  comments: {},
});

const onLoaded: ((me: string) => void)[] = [];
/** Run `f(me)` after every (re)load, before the workspace renders. */
export const afterLoad = (f: (me: string) => void) => void onLoaded.push(f);

const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

/** Next issue number, tracked outside the store: store reads lag until flush. */
let nextNumber = 0;

const PROJECT_KEY = "lr.project";

/** Load everything, showing one project (the last one picked, else the first). */
export async function load() {
  const s = await repo.load();
  onLoaded.forEach((f) => f(s.me));
  const picked = localStorage.getItem(PROJECT_KEY);
  const project = s.projects.find((p) => p.id === picked) ?? s.projects[0];
  nextNumber = project.nextNumber;
  setDb((d) => {
    d.me = s.me;
    d.project = project;
    d.projects = s.projects;
    d.users = byId(s.users);
    d.sprints = byId(s.sprints.filter((x) => x.projectId === project.id));
    d.issues = byId(s.issues.filter((x) => x.projectId === project.id));
    d.comments = {};
    d.ready = true;
  });
}

/** Switch project (reloads, so the board and backlog are current). */
export async function selectProject(id: string) {
  localStorage.setItem(PROJECT_KEY, id);
  setOpenId(null);
  setCursor(null);
  await load();
}

// ---------- UI state ----------

export type View = "backlog" | "board" | "settings" | "security" | "import";
export const [view, setView] = createSignal<View>("backlog");
/** Keyboard cursor (highlighted row/card). */
export const [cursor, setCursor] = createSignal<string | null>(null);
/** Issue shown in the side panel. */
export const [openId, setOpenId] = createSignal<string | null>(null);
export const [chips, setChips] = createSignal<Chip[]>([]);
export type Overlay =
  | { kind: "cmdk"; query?: string }
  | { kind: "create"; sprintId?: string | null; parentId?: string | null; type?: IssueType }
  | { kind: "help" }
  | { kind: "pick"; field: "assigneeId" | "status" | "priority" | "sprintId"; issueId: string }
  | { kind: "ai"; mode: "ask" | "intake"; text: string };
export const [overlay, setOverlay] = createSignal<Overlay | null>(null);
/** Panel field to focus when opened from a shortcut. */
export type PanelFocus = "summary" | "comment" | "child";
export const [panelFocus, setPanelFocus] = createSignal<PanelFocus | null>(null);

export function openIssue(id: string, focus: PanelFocus | null = null) {
  setCursor(id);
  setOpenId(id);
  setPanelFocus(focus);
}

// ---------- Derived ----------

export const me = () => db.users[db.me];
export const activeSprint = createMemo(() => Object.values(db.sprints).find((s) => s.state === "active"));
export const openSprints = createMemo(() =>
  Object.values(db.sprints)
    .filter((s) => s.state !== "closed")
    .sort((a, b) => a.order - b.order),
);
export const epics = createMemo(() =>
  Object.values(db.issues)
    .filter((i) => i.type === "epic")
    .sort((a, b) => a.rank - b.rank),
);
/** Non-epic issues passing the filter chips, sorted by rank. */
export const visible = createMemo(() =>
  applyFilters(
    Object.values(db.issues).filter((i) => i.type !== "epic"),
    chips(),
    { me: db.me, activeSprint: activeSprint()?.id ?? null, issues: db.issues },
  ).sort((a, b) => a.rank - b.rank),
);

/** Direct children of an issue, by rank. */
export const childrenOf = (id: string) =>
  Object.values(db.issues)
    .filter((i) => i.parentId === id)
    .sort((a, b) => a.rank - b.rank);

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

const history = createHistory((text) => toast(text));
/**
 * Record an undoable action; optionally toast it with an Undo button.
 * Pass `redo` to make it redoable after an undo.
 */
export function pushUndo(label: string, undo: () => void, showToast = false, redo?: () => void) {
  const entry = history.push({ label, undo, redo });
  if (showToast) toast(label, () => void history.undoEntry(entry));
}
export const undoLast = () => history.undo();
export const redoLast = () => history.redo();

function sync<T>(p: Promise<T>, revert: () => void, what: string): Promise<T | undefined> {
  setPending((n) => n + 1);
  return p
    .catch((e) => {
      revert();
      toast(`Couldn't ${what}: ${e instanceof Error ? e.message : e}. Reverted.`, undefined, true);
      return undefined;
    })
    .finally(() => setPending((n) => n - 1));
}

// ---------- Mutations (optimistic) ----------

const now = () => new Date().toISOString();

export function updateIssue(id: string, patch: IssuePatch, opts: { undo?: string | false; silent?: boolean } = {}) {
  const cur = db.issues[id];
  if (!cur) return;
  if ("type" in patch || "parentId" in patch) {
    const err = hierarchyError({ ...snapshot(cur), ...patch } as Issue, db.issues, cur.type);
    if (err) return void toast(err, undefined, true);
  }
  const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, snapshot(cur)[k as keyof Issue]])) as IssuePatch;
  setDb((d) => void Object.assign(d.issues[id], patch, { updatedAt: now() }));
  const label = opts.undo ?? `Updated ${cur.key}`;
  const revert = () => setDb((d) => void (d.issues[id] && Object.assign(d.issues[id], prev)));
  if (label !== false)
    pushUndo(label, () => updateIssue(id, prev, { undo: false }), !opts.silent, () => updateIssue(id, patch, { undo: false }));
  return sync(repo.updateIssue(id, patch), revert, `update ${cur.key}`);
}

/** Optimistic create. Returns null (and toasts why) if the parent is the wrong level. */
export function createIssue(input: Omit<NewIssue, "projectId">, opts: { undo?: boolean } = {}): Issue | null {
  const project = db.project!;
  const err = hierarchyError(
    { id: "", key: "", type: input.type ?? "task", parentId: input.parentId ?? null, projectId: project.id },
    db.issues,
  );
  if (err) {
    toast(err, undefined, true);
    return null;
  }
  const id = crypto.randomUUID();
  const key = `${project.key}-${nextNumber++}`;
  const t = now();
  const optimistic: Issue = {
    type: "task",
    description: "",
    status: "todo",
    priority: "medium",
    assigneeId: null,
    reporterId: db.me,
    parentId: null,
    sprintId: null,
    points: null,
    labels: [],
    rank: Date.now(),
    ...input,
    id,
    projectId: project.id,
    key,
    createdAt: t,
    updatedAt: t,
  };
  setDb((d) => {
    d.issues[id] = optimistic;
    d.project!.nextNumber = nextNumber;
  });
  if (opts.undo !== false) {
    // Undo deletes it; redo puts back exactly what was deleted (edits included).
    let restore: (() => void) | undefined;
    pushUndo(`Created ${key}`, () => void (restore = removeIssue(id)), true, () => restore?.());
  }
  const { id: _i, key: _k, createdAt: _c, updatedAt: _u, projectId: _p, ...fields } = optimistic;
  void sync(
    repo.createIssue({ ...fields, id, projectId: project.id }).then((saved) => {
      // Server owns the key; reconcile if it differs.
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

export function deleteIssue(id: string, opts: { undo?: boolean } = {}) {
  const cur = db.issues[id];
  if (!cur) return;
  const n = childrenOf(id).length;
  const label = `Deleted ${cur.key}${n ? ` (${n} children unlinked)` : ""}`;
  let restore = removeIssue(id);
  if (opts.undo !== false && restore)
    pushUndo(label, () => restore?.(), true, () => void (restore = removeIssue(id)));
}

/** Optimistic delete. Returns a function that restores the issue (and re-links its children). */
function removeIssue(id: string): (() => void) | undefined {
  const cur = db.issues[id];
  if (!cur) return;
  const copy = snapshot(cur) as Issue;
  const plain = JSON.parse(JSON.stringify(copy)) as Issue;
  // Children are orphaned (the server does ON DELETE SET NULL); restoring re-links them.
  const kids = childrenOf(id).map((c) => c.id);
  const relink = (to: string | null) => setDb((d) => kids.forEach((k) => d.issues[k] && (d.issues[k].parentId = to)));
  setDb((d) => {
    delete d.issues[id];
  });
  relink(null);
  if (openId() === id) setOpenId(null);
  void sync(
    repo.deleteIssue(id),
    () => {
      setDb((d) => void (d.issues[id] = plain));
      relink(id);
    },
    `delete ${plain.key}`,
  );
  return () => {
    setDb((d) => void (d.issues[id] = plain));
    relink(id);
    void sync(
      repo.restoreIssue(plain).then(() => Promise.all(kids.map((k) => repo.updateIssue(k, { parentId: id })))),
      () => {
        setDb((d) => void delete d.issues[id]);
        relink(null);
      },
      `restore ${plain.key}`,
    );
  };
}

export async function loadComments(issueId: string) {
  const list = await repo.listComments(issueId);
  setDb((d) => void (d.comments[issueId] = list));
}

export function addComment(issueId: string, body: string) {
  const tmp: Comment = { id: crypto.randomUUID(), issueId, authorId: db.me, body, createdAt: now() };
  setDb((d) => void (d.comments[issueId] = [...(d.comments[issueId] ?? []), tmp]));
  return sync(
    repo.addComment(issueId, body).then((saved) =>
      setDb((d) => void (d.comments[issueId] = d.comments[issueId].map((c) => (c.id === tmp.id ? saved : c)))),
    ),
    () => setDb((d) => void (d.comments[issueId] = d.comments[issueId].filter((c) => c.id !== tmp.id))),
    "add comment",
  );
}

/** Optimistic edit of my own preferences (Settings). */
export function updateProfile(patch: ProfilePatch) {
  const cur = db.users[db.me];
  if (!cur) return;
  const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, snapshot(cur)[k as keyof User]])) as ProfilePatch;
  setDb((d) => void Object.assign(d.users[d.me], patch));
  return sync(
    repo.updateProfile(patch),
    () => setDb((d) => void Object.assign(d.users[d.me], prev)),
    "save your preferences",
  );
}

export async function resetDemo() {
  await repo.reset();
  setOpenId(null);
  setCursor(null);
  setChips([]);
  history.clear();
  await load();
  toast("Demo data reset");
}

/** Rank that sorts between two neighbours (either may be missing). */
export function rankBetween(before?: number, after?: number) {
  if (before === undefined && after === undefined) return Date.now();
  if (before === undefined) return after! - 1000;
  if (after === undefined) return before + 1000;
  return (before + after) / 2;
}
