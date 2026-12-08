import { createMemo, createSignal, createStore, snapshot } from "solid-js";
import { createRepository, onWaking } from "../data/backend";
import { withLatency, type Repository } from "../data/repo";
import type { Comment, Issue, IssuePatch, NewIssue, Project, Sprint, User } from "../data/types";
import { applyFilters, type Chip } from "./filters";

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
  users: Record<string, User>;
  sprints: Record<string, Sprint>;
  issues: Record<string, Issue>;
  comments: Record<string, Comment[]>;
}

export const [db, setDb] = createStore<DB>({
  ready: false,
  me: "u1",
  project: null,
  users: {},
  sprints: {},
  issues: {},
  comments: {},
});

const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

/** Next issue number, tracked outside the store: store reads lag until flush. */
let nextNumber = 0;

export async function load() {
  const s = await repo.load();
  nextNumber = s.projects[0].nextNumber;
  setDb((d) => {
    d.me = s.me;
    d.project = s.projects[0];
    d.users = byId(s.users);
    d.sprints = byId(s.sprints);
    d.issues = byId(s.issues);
    d.comments = {};
    d.ready = true;
  });
}

// ---------- UI state ----------

export type View = "backlog" | "board" | "security";
export const [view, setView] = createSignal<View>("backlog");
/** Keyboard cursor (highlighted row/card). */
export const [cursor, setCursor] = createSignal<string | null>(null);
/** Issue shown in the side panel. */
export const [openId, setOpenId] = createSignal<string | null>(null);
export const [chips, setChips] = createSignal<Chip[]>([]);
export type Overlay =
  | { kind: "cmdk"; query?: string }
  | { kind: "create"; sprintId?: string | null }
  | { kind: "help" }
  | { kind: "pick"; field: "assigneeId" | "status" | "priority" | "sprintId"; issueId: string }
  | { kind: "ai"; mode: "ask" | "intake"; text: string };
export const [overlay, setOverlay] = createSignal<Overlay | null>(null);
/** Panel field to focus when opened from a shortcut. */
export const [panelFocus, setPanelFocus] = createSignal<"summary" | "comment" | null>(null);

export function openIssue(id: string, focus: "summary" | "comment" | null = null) {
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
    { me: db.me, activeSprint: activeSprint()?.id ?? null },
  ).sort((a, b) => a.rank - b.rank),
);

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

const undoStack: { label: string; run: () => void }[] = [];
/** Record an undoable action; optionally toast it with an Undo button. */
export function pushUndo(label: string, run: () => void, showToast = false) {
  const entry = { label, run };
  undoStack.push(entry);
  if (undoStack.length > 50) undoStack.shift();
  if (showToast)
    toast(label, () => {
      const i = undoStack.indexOf(entry);
      if (i >= 0) undoStack.splice(i, 1);
      run();
    });
}
export function undoLast() {
  const u = undoStack.pop();
  if (!u) return toast("Nothing to undo");
  u.run();
  toast(`Undid: ${u.label}`);
}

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
  const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, snapshot(cur)[k as keyof Issue]])) as IssuePatch;
  setDb((d) => void Object.assign(d.issues[id], patch, { updatedAt: now() }));
  const label = opts.undo ?? `Updated ${cur.key}`;
  const revert = () => setDb((d) => void (d.issues[id] && Object.assign(d.issues[id], prev)));
  if (label !== false) pushUndo(label, () => updateIssue(id, prev, { undo: false }), !opts.silent);
  return sync(repo.updateIssue(id, patch), revert, `update ${cur.key}`);
}

export function createIssue(input: Omit<NewIssue, "projectId">, opts: { undo?: boolean } = {}) {
  const project = db.project!;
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
    epicId: null,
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
  if (opts.undo !== false) pushUndo(`Created ${key}`, () => deleteIssue(id, { undo: false }), true);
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
  const copy = snapshot(cur) as Issue;
  const plain = JSON.parse(JSON.stringify(copy)) as Issue;
  setDb((d) => {
    delete d.issues[id];
  });
  if (openId() === id) setOpenId(null);
  const restore = () => {
    setDb((d) => void (d.issues[id] = plain));
    return sync(repo.restoreIssue(plain), () => setDb((d) => void delete d.issues[id]), `restore ${plain.key}`);
  };
  if (opts.undo !== false) pushUndo(`Deleted ${plain.key}`, restore, true);
  return sync(repo.deleteIssue(id), () => setDb((d) => void (d.issues[id] = plain)), `delete ${plain.key}`);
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

export async function resetDemo() {
  await repo.reset();
  setOpenId(null);
  setCursor(null);
  setChips([]);
  undoStack.length = 0;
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
