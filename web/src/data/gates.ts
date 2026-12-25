import { isOpen, type Build, type Issue, type Status } from "./types";

/** How one thing a task waits for stands: not started, under way, waiting for you, failed, or out of the way. */
export type WaitState = "not" | "now" | "you" | "failed" | "in";
/** `short` is for a row, which has no room for "release.yml on v1.4.0". */
export type Awaited = { name: string; short?: string; state: WaitState };
/** What opens next for a task, and everything that must be in first. */
export type Gate = { to: "start" | "close"; items: Awaited[] };

const waitState = (s: Status): WaitState => (!isOpen(s) ? "in" : s === "needs_you" ? "you" : s === "doing" || s === "verify" ? "now" : "not");

/** The tasks this one waits for. One that was deleted doesn't count. */
export const awaited = (tasks: Pick<Issue, "key" | "status">[]): Awaited[] => tasks.map((t) => ({ name: t.key, state: waitState(t.status) }));
const BUILD_STATE: Record<Build["state"], WaitState> = { waiting: "not", unseen: "not", running: "now", passed: "in", failed: "failed" };
/** The GitHub Actions builds it waits for. */
export const awaitedBuilds = (builds: Pick<Build, "name" | "workflow" | "state">[]): Awaited[] =>
  builds.map((b) => ({ name: b.name, short: b.workflow || b.name, state: BUILD_STATE[b.state] }));
/** The Done-when checks: in, once they have evidence. */
export const checked = (i: Pick<Issue, "doneWhen">): Awaited[] => i.doneWhen.map((c) => ({ name: c.text, state: c.evidence?.trim() ? "in" : "not" }));

/**
 * The gate a task is at. It can't start while a task it waits for is
 * open or a build hasn't passed; after
 * that its own checks keep it from Done. Null when it waits for nothing.
 */
export function nextGate(
  i: Pick<Issue, "id" | "status" | "doneWhen">,
  db: { blockers: Record<string, string[]>; issues: Record<string, Issue>; builds: Record<string, Build[]> },
): Gate | null {
  if (!isOpen(i.status)) return null;
  const items = [...awaited((db.blockers[i.id] ?? []).map((id) => db.issues[id]).filter(Boolean)), ...awaitedBuilds(db.builds[i.id] ?? [])];
  const waiting = i.status === "later" || i.status === "ready";
  if (items.some((x) => x.state !== "in") || (items.length && waiting)) return { to: "start", items };
  return i.doneWhen.length ? { to: "close", items: checked(i) } : null;
}

const SAID: Record<WaitState, string> = { not: "not yet", now: "under way", you: "needs you", failed: "failed", in: "in" };
const URGENT: WaitState[] = ["failed", "you", "now", "not"];
/** What isn't in yet: first what failed, then what waits for you or is under way. */
const left = (g: Gate) => URGENT.flatMap((s) => g.items.filter((x) => x.state === s));

/** Names only what is in the way. */
export function gateWords(g: Gate): { text: string; tone?: "you" | "failed" } {
  const l = left(g);
  if (!l.length) return { text: g.to === "start" ? "Can start" : "Ready for Done" };
  if (g.to === "close") return { text: `${l.length} left` };
  const more = l.length > 1 ? ` +${l.length - 1}` : "";
  const { state } = l[0];
  const name = l[0].short ?? l[0].name;
  return state === "you" || state === "failed" ? { text: `${name} ${SAID[state]}${more}`, tone: state } : { text: name + more };
}

/** The whole gate in words, for the tooltip and for screen readers. */
export const gateSaid = (g: Gate) =>
  `${g.to === "start" ? "Before it can start" : "Done when"}: ${g.items.map((x) => `${x.name} (${g.to === "close" ? (x.state === "in" ? "has evidence" : "no evidence yet") : SAID[x.state]})`).join(", ")}`;

/** A row has room for four lines. Past that, what is in shares one, and what is in the way comes first. */
export function lines(g: Gate): WaitState[] {
  if (g.items.length <= 4) return g.items.map((x) => x.state);
  const l = left(g).map((x) => x.state);
  return l.length === g.items.length ? l.slice(0, 4) : ["in", ...l.slice(0, 3)];
}
