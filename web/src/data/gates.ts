import { isOpen, type Issue, type Status } from "./types";

/** How one thing a task waits for stands: not started, under way, waiting for you, or out of the way. */
export type WaitState = "not" | "now" | "you" | "in";
export type Awaited = { name: string; state: WaitState };
/** What opens next for a task, and everything that must be in first. */
export type Gate = { to: "start" | "close"; items: Awaited[] };

const waitState = (s: Status): WaitState => (!isOpen(s) ? "in" : s === "needs_you" ? "you" : s === "doing" || s === "verify" ? "now" : "not");

/** The tasks this one waits for. One that was deleted doesn't count. */
export const awaited = (tasks: Pick<Issue, "key" | "status">[]): Awaited[] => tasks.map((t) => ({ name: t.key, state: waitState(t.status) }));
/** The Done-when checks: in, once they have evidence. */
export const checked = (i: Pick<Issue, "doneWhen">): Awaited[] => i.doneWhen.map((c) => ({ name: c.text, state: c.evidence?.trim() ? "in" : "not" }));

/**
 * The gate a task is at. It can't start while a task it waits for is open; after
 * that its own checks keep it from closing. Null when it waits for nothing.
 */
export function nextGate(i: Pick<Issue, "id" | "status" | "doneWhen">, blockers: Record<string, string[]>, issues: Record<string, Issue>): Gate | null {
  if (!isOpen(i.status)) return null;
  const tasks = awaited((blockers[i.id] ?? []).map((id) => issues[id]).filter(Boolean));
  const waiting = i.status === "later" || i.status === "ready";
  if (tasks.some((t) => t.state !== "in") || (tasks.length && waiting)) return { to: "start", items: tasks };
  return i.doneWhen.length ? { to: "close", items: checked(i) } : null;
}

const URGENT: WaitState[] = ["you", "now", "not"];
/** What isn't in yet: first what waits for you, then what is under way. */
const left = (g: Gate) => URGENT.flatMap((s) => g.items.filter((x) => x.state === s));

/** Names only what is in the way. */
export function gateWords(g: Gate): { text: string; you: boolean } {
  const l = left(g);
  if (!l.length) return { text: g.to === "start" ? "Can start" : "Can close", you: false };
  if (g.to === "close") return { text: `${l.length} left`, you: false };
  const more = l.length > 1 ? ` +${l.length - 1}` : "";
  return l[0].state === "you" ? { text: `${l[0].name} needs you${more}`, you: true } : { text: l[0].name + more, you: false };
}

const SAID: Record<WaitState, string> = { not: "not yet", now: "under way", you: "needs you", in: "in" };
/** The whole gate in words, for the tooltip and for screen readers. */
export const gateSaid = (g: Gate) =>
  `${g.to === "start" ? "Before it can start" : "Done when"}: ${g.items.map((x) => `${x.name} (${g.to === "close" ? (x.state === "in" ? "has evidence" : "no evidence yet") : SAID[x.state]})`).join(", ")}`;

/** A row has room for four lines. Past that, what is in shares one, and what is in the way comes first. */
export function lines(g: Gate): WaitState[] {
  if (g.items.length <= 4) return g.items.map((x) => x.state);
  const l = left(g).map((x) => x.state);
  return l.length === g.items.length ? l.slice(0, 4) : ["in", ...l.slice(0, 3)];
}
