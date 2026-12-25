import { FLOW, type Issue, type Status } from "./types";

/** Board lane: one per shown track or milestone, "" for neither, "*" for everything (ungrouped). */
export interface Lane {
  key: string;
  name: string;
  cells: Record<Status, Issue[]>;
}

const DONE_SHOWN = 15;

/** One lane, its cards by status. Done is newest first, and only the latest. */
export function lane(key: string, name: string, issues: readonly Issue[]): Lane {
  const cells = Object.fromEntries(FLOW.map((s) => [s, issues.filter((i) => i.status === s)])) as Record<Status, Issue[]>;
  cells.done = cells.done.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, DONE_SHOWN);
  return { key, name, cells };
}

/**
 * A lane for each group, then one for tasks in none. `groupOf` is a task's group, or null; a task whose group has
 * no lane is left out. An empty lane is a place to drop a card, but with a filter on it only hides what was asked for.
 */
export function groupLanes(groups: readonly { id: string; name: string }[], issues: readonly Issue[], groupOf: (i: Issue) => string | null, none: string, filtering: boolean): Lane[] {
  const lanes = [...groups.map((g) => lane(g.id, g.name, issues.filter((i) => groupOf(i) === g.id))), lane("", none, issues.filter((i) => groupOf(i) === null))];
  return filtering ? lanes.filter((l) => FLOW.some((s) => l.cells[s].length)) : lanes;
}
