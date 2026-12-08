import { createMemo, createSignal } from "solid-js";
import { epicOf } from "../data/hierarchy";
import type { Issue, Status } from "../data/types";
import { STATUSES } from "../data/types";
import { activeSprint, afterLoad, db, openSprints, view, visible } from "./store";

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

// ---------- Board swimlanes ----------

export type BoardGroup = "epic" | "none";
interface BoardPrefs {
  group: BoardGroup;
  /** Collapsed lane ids ("none" is the no-epic lane). */
  collapsed: string[];
}
/** Per user (keyed by member id) and per device. Default: grouped by epic. */
let prefsUser = "";
const prefsKey = () => `lr.board.${prefsUser}`;
const readPrefs = (): BoardPrefs => {
  try {
    return { group: "epic", collapsed: [], ...JSON.parse(localStorage.getItem(prefsKey()) ?? "{}") };
  } catch {
    return { group: "epic", collapsed: [] };
  }
};
const [boardPrefs, setBoardPrefsRaw] = createSignal<BoardPrefs>({ group: "epic", collapsed: [] });
/** Call once the signed-in member is known. */
export const loadBoardPrefs = (me: string) => {
  prefsUser = me;
  setBoardPrefsRaw(readPrefs());
};
const setBoardPrefs = (p: BoardPrefs) => {
  localStorage.setItem(prefsKey(), JSON.stringify(p));
  setBoardPrefsRaw(p);
};
afterLoad(loadBoardPrefs);
export const boardGroup = () => boardPrefs().group;
export const setBoardGroup = (group: BoardGroup) => setBoardPrefs({ ...boardPrefs(), group });
export const isCollapsed = (laneId: string) => boardPrefs().collapsed.includes(laneId);
export const toggleLane = (laneId: string) => {
  const c = boardPrefs().collapsed;
  setBoardPrefs({ ...boardPrefs(), collapsed: c.includes(laneId) ? c.filter((x) => x !== laneId) : [...c, laneId] });
};
export const setAllCollapsed = (collapsed: boolean) =>
  setBoardPrefs({ ...boardPrefs(), collapsed: collapsed ? boardLanes().map((l) => l.id) : [] });

export interface Lane {
  /** Epic id, "none" for issues without an epic, "all" when ungrouped. */
  id: string;
  epic: Issue | null;
  cols: Record<Status, Issue[]>;
  count: number;
  done: number;
  points: number;
}

/** Active-sprint issues by swimlane (epic, in epic rank order; no-epic last), then status. */
export const boardLanes = createMemo<Lane[]>(() => {
  const cols = boardColumns();
  const lanes = new Map<string, Lane>();
  const lane = (id: string, epic: Issue | null) => {
    let l = lanes.get(id);
    if (!l) {
      l = { id, epic, count: 0, done: 0, points: 0, cols: Object.fromEntries(STATUSES.map((s) => [s, []])) as unknown as Record<Status, Issue[]> };
      lanes.set(id, l);
    }
    return l;
  };
  const grouped = boardGroup() === "epic";
  for (const s of STATUSES)
    for (const i of cols[s]) {
      const e = grouped ? epicOf(i, db.issues) : undefined;
      const l = grouped ? lane(e?.id ?? "none", e ?? null) : lane("all", null);
      l.cols[s].push(i);
      l.count++;
      if (s === "done") l.done++;
      l.points += i.points ?? 0;
    }
  if (!grouped) return [lanes.get("all") ?? lane("all", null)];
  return [...lanes.values()].sort((a, b) => (a.epic?.rank ?? Infinity) - (b.epic?.rank ?? Infinity));
});

/** Issue ids in on-screen order for j/k navigation. */
export const navIds = createMemo<string[]>(() =>
  view() === "board"
    ? boardLanes().flatMap((l) => (isCollapsed(l.id) && l.id !== "all" ? [] : STATUSES.flatMap((s) => l.cols[s].map((i) => i.id))))
    : backlogRows().flatMap((r) => (r.kind === "i" ? [r.id] : [])),
);
