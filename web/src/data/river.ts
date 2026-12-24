import { said, shown } from "./changes";
import { todayIn } from "./rules";
import type { Change, HistoryItem, HistoryKind, HistorySummary, Wait } from "./types";

/** The river: the history by session, one lane for each project. Words and shapes; River.tsx draws them. */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** "1 task", "3 tasks". */
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

/** "35 min", "1 h 10 min", "3 days". */
export function span(ms: number): string {
  const min = Math.max(1, Math.round(ms / MIN));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 && h < 24 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.round(ms / DAY)} days`;
}

/** Heard from less than this long ago, a session is running (session_state in SQL has the same rule). */
const RUNNING = 60 * MIN;

/** The item as it stands now: a session that went quiet has stopped, though nothing was saved to say so. */
export const aged = (item: HistoryItem, now: number): HistoryItem =>
  item.state === "running" && now - Date.parse(item.lastAt) > RUNNING ? { ...item, state: "stopped" } : item;

/** What a history read again has that it hadn't: items that are new, and ones that went on. Newest first in both. */
export function news(old: readonly HistoryItem[], next: readonly HistoryItem[]): { added: string[]; changed: string[] } {
  const was = new Map(old.map((x) => [x.id, x]));
  const oldest = old.at(-1)?.startedAt ?? "";
  const added: string[] = [];
  const changed: string[] = [];
  for (const x of next) {
    const o = was.get(x.id);
    // Older than all that was shown: only further down the list, not new.
    if (!o) x.startedAt >= oldest && added.push(x.id);
    else if (o.total !== x.total || o.summary !== x.summary || o.state !== x.state) changed.push(x.id);
  }
  return { added, changed };
}

/** The status a change moved its task to. */
const movedTo = (c: Change) => (c.kind === "task" ? c.fields.find((f) => f.field === "status")?.to : undefined);

/** Tasks an item moved to a status, each once. */
function moved(item: HistoryItem, to: string): Change[] {
  const last = new Map<string, Change>();
  for (const c of item.changes) if (movedTo(c) === to && c.issueId) last.set(c.issueId, c);
  return [...last.values()];
}

// ---------- Lanes ----------

/** Whether a project still exists. */
type Known = (projectId: string) => boolean;
const any: Known = () => true;

/** What belongs to no project (tokens, imports), or to one that is gone, shares the lane "". */
export const laneOf = (item: HistoryItem, known = any) => (item.projectId && known(item.projectId) ? item.projectId : "");

/** The lanes from left to right: the project last worked on comes first. */
export const lanes = (items: readonly HistoryItem[], known = any): string[] => [...new Set(items.map((x) => laneOf(x, known)))];

export interface Segment {
  lane: string;
  waiting: boolean;
  part: "all" | "above" | "below";
}

/**
 * The lines beside each item, newest first. A lane begins at its oldest item
 * and runs up to now; it is dashed while something in the project waits for
 * the person. With more items to load (`more`), no beginning is known yet.
 */
export function segments(items: readonly HistoryItem[], waits: readonly Wait[], more: boolean, known = any): Segment[][] {
  const oldest = new Map(items.map((x, i) => [laneOf(x, known), i]));
  const all = lanes(items, known);
  /** Just above item i; past the last one, just below it. */
  const waiting = (lane: string, i: number) => {
    const at = i === 0 ? undefined : items[i - 1].startedAt;
    return waits.some((w) => w.projectId === lane && (at === undefined ? !w.until : w.since < at && (!w.until || w.until > at)));
  };
  return items.map((item, i) =>
    all.flatMap((lane): Segment[] => {
      const goesOn = more || oldest.get(lane)! > i;
      if (lane !== laneOf(item, known)) return goesOn ? [{ lane, waiting: waiting(lane, i), part: "all" }] : [];
      const above: Segment = { lane, waiting: waiting(lane, i), part: "above" };
      return goesOn ? [above, { lane, waiting: waiting(lane, i + 1), part: "below" }] : [above];
    }),
  );
}

// ---------- Words ----------

/** The first line of a summary, or its first sentence if that is long. */
function firstLine(summary: string): string {
  const line = summary.trim().split("\n")[0].replace(/^[#*\-\s]+|\*\*/g, "");
  if (line.length <= 120) return line;
  const sentence = /^.{20,160}?[.!?](?=\s)/.exec(line);
  return sentence ? sentence[0] : clip(line, 140);
}

const titled = (c: Change) => clip(c.kind === "task" ? c.title : (c.task ?? c.key), 90);

/** What an item did, in one line. */
export function headline(item: HistoryItem): string {
  if (item.summary) return firstLine(item.summary);
  const you = item.type === "human";
  const who = (did: string) => (you ? `You ${did}` : did[0].toUpperCase() + did.slice(1));
  const done = moved(item, "done");
  if (done.length) return who(done.length === 1 ? `finished “${titled(done[0])}”` : `finished ${done.length} tasks`);
  if (item.type === "session") {
    const last = item.changes.filter((c) => c.issueId).at(-1);
    if (last) return `${item.state === "running" ? "Working on" : "Stopped while working on"} “${titled(last)}”`;
    return item.state === "running" ? "Working now" : "Stopped without wrapping up";
  }
  const made = item.changes.filter((c) => c.kind === "task" && c.action === "created");
  if (made.length > 1 && made.length === item.changes.length) return who(`added ${made.length} tasks`);
  const first = item.changes[0];
  if (item.total === 1 && first) {
    const s = said(first);
    return who([s.lead, s.key, s.tail, first.kind === "task" || !first.issueId ? `“${clip(first.title, 90)}”` : ""].filter(Boolean).join(" "));
  }
  const tasks = new Set(item.changes.map((c) => c.issueId).filter(Boolean)).size;
  return who(`made ${count(item.total, "change")}${tasks ? ` on ${count(tasks, "task")}` : ""}`);
}

/** The line under it: how long it took, or when it was last heard from. */
export function duration(item: HistoryItem, time: (iso: string) => string, now = Date.now()): string {
  const start = Date.parse(item.startedAt);
  if (item.state === "running") return `${span(now - start)} so far`;
  if (item.state === "stopped") return `last heard from at ${time(item.lastAt)}`;
  const ms = Date.parse(item.lastAt) - start;
  return ms < MIN ? "" : span(ms);
}

/** "$1.84". */
export const dollars = (usd: number) => (usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`);

/** What sessions cost together, and how many of them said so. */
export function spent(items: readonly Pick<HistoryItem, "costUsd">[]): string {
  const said = items.filter((i) => i.costUsd != null);
  if (!said.length) return "";
  const sum = dollars(said.reduce((n, i) => n + i.costUsd!, 0));
  return said.length === items.length ? sum : `${sum} (${said.length} of ${items.length} said what they cost)`;
}

export interface Tag {
  tone: "" | "good" | "wait";
  text: string;
}

/** What to notice about an item without opening it. */
export function tags(item: HistoryItem, waits: readonly Wait[], shipped: (artifactId: string) => boolean, now = Date.now()): Tag[] {
  const out: Tag[] = [];
  if (item.state === "running") out.push({ tone: "", text: "Running" });
  if (item.state === "stopped") out.push({ tone: "wait", text: "Didn’t wrap up" });
  const done = moved(item, "done").length;
  if (done) out.push({ tone: "good", text: `${done} finished` });
  for (const c of item.changes)
    if (c.kind === "artifact" && c.action === "created" && c.itemId && shipped(c.itemId)) out.push({ tone: "good", text: `Build: ${clip(c.title, 60)}` });
  for (const c of item.changes) {
    const wait = waits.find((w) => w.issueId === c.issueId && (w.since === c.at || w.until === c.at));
    if (!wait || c.kind !== "task") continue;
    if (wait.until === c.at) out.push({ tone: "", text: `Answered after ${span(Date.parse(wait.until) - Date.parse(wait.since))}` });
    else if (wait.until) out.push({ tone: "", text: `Asked you: ${clip(wait.title, 60)}` });
    else out.push({ tone: "wait", text: `Waits for you, ${span(now - Date.parse(wait.since))}: ${clip(wait.title, 60)}` });
  }
  const gone = item.changes.filter((c) => c.kind === "task" && c.action === "deleted").length;
  if (gone) out.push({ tone: "", text: `${gone} deleted` });
  return out;
}

export interface ItemTask {
  /** The task's id, or "" for what isn't about a task. */
  id: string;
  key: string;
  title: string;
  /** Its status before and after, when that changed. */
  from: string;
  to: string;
  changes: Change[];
}

/** An item's changes under the task they belong to, in the order it got to them. */
export function byTask(item: HistoryItem): ItemTask[] {
  const out = new Map<string, ItemTask>();
  for (const c of item.changes) {
    const id = c.issueId ?? "";
    let t = out.get(id);
    if (!t) out.set(id, (t = { id, key: "", title: id ? "" : "Not on a task", from: "", to: "", changes: [] }));
    t.changes.push(c);
    if (!id) continue;
    t.key = c.key;
    t.title = (c.kind === "task" ? c.title : c.task) || t.title || c.key;
    const status = c.kind === "task" && c.fields.find((f) => f.field === "status");
    if (status) {
      if (!t.to) t.from = status.from === null ? "" : shown("status", status.from);
      t.to = shown("status", status.to);
    }
  }
  return [...out.values()];
}

// ---------- The sentence on top ----------

export interface Phrase {
  text: string;
  /** Pressing it shows only the sessions it counts. */
  kind?: HistoryKind;
}

/** "today at 14:10", "on Monday at 18:40", "on 4 December at 20:40". */
export function whenLooked(iso: string, timeZone: string, now = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(undefined, { timeZone, hour: "2-digit", minute: "2-digit" });
  const days = Math.round((Date.parse(todayIn(timeZone, now)) - Date.parse(todayIn(timeZone, at))) / DAY);
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  const day = at.toLocaleDateString(undefined, days < 7 ? { timeZone, weekday: "long" } : { timeZone, day: "numeric", month: "long" });
  return `on ${day} at ${time}`;
}

const list = (parts: Phrase[]): Phrase[] => parts.flatMap((p, i) => (i === 0 ? [p] : [{ text: i === parts.length - 1 ? " and " : ", " }, p]));

/** What happened since they last looked, in words made of counts. */
export function sentence(s: HistorySummary, looked: string | null): Phrase[] {
  const did: Phrase[] = [];
  if (s.finished) did.push({ text: `${count(s.finished, "task")} finished`, kind: "finished" });
  if (s.builds) did.push({ text: `${count(s.builds, "build")} went out`, kind: "builds" });
  const now: Phrase[] = [];
  if (s.waiting) now.push({ text: s.waiting === 1 ? "1 thing waits for you" : `${s.waiting} things wait for you`, kind: "waiting" });
  if (s.stopped) now.push({ text: `${count(s.stopped, "session")} never wrapped up`, kind: "stopped" });
  return [
    { text: looked ? `Since you last looked ${looked}, ` : "In the last 7 days, " },
    ...(did.length ? list(did) : [{ text: s.changes ? "no task was finished" : "nothing changed" }]),
    { text: "." },
    ...(now.length ? [{ text: " " }, ...list(now), { text: "." }] : []),
  ];
}

/** Whole days with nothing in them between two items, when worth saying. */
export function quiet(newer: HistoryItem, older: HistoryItem, timeZone: string): string {
  const day = (iso: string) => Date.parse(todayIn(timeZone, new Date(iso)));
  const n = Math.round((day(newer.startedAt) - day(older.startedAt)) / DAY) - 1;
  return n >= 2 ? `${n} quiet days` : "";
}
