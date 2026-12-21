/**
 * Manual order (rank) for lists you can drag in: the board's columns and
 * cells, and the task list's track groups. Pure, so it is tested on its own.
 */

/** A rank between two neighbours; either end may be open. */
export function rankBetween(before?: number, after?: number) {
  if (before === undefined && after === undefined) return Date.now();
  if (before === undefined) return after! - 1000;
  if (after === undefined) return before + 1000;
  return (before + after) / 2;
}

/**
 * Where a dragged item lands in a list shown in rank order: just before
 * `before`, or at the end when that is null. `moved` is false when the drop
 * leaves it where it already was in this list, so nothing needs saving.
 */
export function placeIn(list: readonly { id: string; rank: number }[], id: string, before: string | null): { rank: number; moved: boolean } {
  const rest = list.filter((x) => x.id !== id);
  const k = before ? rest.findIndex((x) => x.id === before) : -1;
  const at = k < 0 ? rest.length : k;
  const rank = at === rest.length ? rankBetween(rest.at(-1)?.rank) : rankBetween(rest[at - 1]?.rank, rest[at].rank);
  const was = list.findIndex((x) => x.id === id);
  return { rank, moved: was < 0 || was !== at };
}

