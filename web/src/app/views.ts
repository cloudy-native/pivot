import { createMemo } from "solid-js";
import type { Issue, Status } from "../data/types";
import { STATUSES } from "../data/types";
import { activeSprint, openSprints, view, visible } from "./store";

/** Derived layouts shared by the views and keyboard navigation. */

export type Row =
  | { kind: "h"; key: string; sprintId: string | null }
  | { kind: "i"; key: string; id: string; sprintId: string | null }
  | { kind: "add"; key: string; sprintId: string | null };

export const sections = createMemo(() => {
  const groups = new Map<string | null, Issue[]>();
  for (const s of openSprints()) groups.set(s.id, []);
  groups.set(null, []);
  for (const i of visible()) {
    const g = groups.get(i.sprintId);
    if (g) g.push(i);
    else if (i.status !== "done") groups.get(null)!.push(i); // closed sprint leftovers
  }
  return [...groups.entries()].map(([sprintId, issues]) => ({ sprintId, issues }));
});

export const backlogRows = createMemo<Row[]>(() =>
  sections().flatMap(({ sprintId, issues }) => [
    { kind: "h", key: `h:${sprintId}`, sprintId } as Row,
    ...issues.map((i) => ({ kind: "i", key: i.id, id: i.id, sprintId }) as Row),
    { kind: "add", key: `a:${sprintId}`, sprintId } as Row,
  ]),
);

export const boardColumns = createMemo(() => {
  const sid = activeSprint()?.id;
  const cols = Object.fromEntries(STATUSES.map((s) => [s, [] as Issue[]])) as Record<Status, Issue[]>;
  for (const i of visible()) if (i.sprintId === sid) cols[i.status].push(i);
  return cols;
});

/** Issue ids in on-screen order for j/k navigation. */
export const navIds = createMemo<string[]>(() =>
  view() === "board"
    ? STATUSES.flatMap((s) => boardColumns()[s].map((i) => i.id))
    : backlogRows().flatMap((r) => (r.kind === "i" ? [r.id] : [])),
);
