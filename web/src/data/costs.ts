import type { CostPage } from "./types";

/** What some sessions cost together. `usd` is null when none of them said. */
export interface Spend {
  usd: number | null;
  said: number;
  sessions: number;
}

export interface CostRow {
  /** "" for sessions outside any project, or in one that is gone. */
  projectId: string;
  /** One for each week, in the order of the weeks. */
  weeks: Spend[];
  total: Spend;
}

const NONE: Spend = { usd: null, said: 0, sessions: 0 };

const add = (a: Spend, b: Spend): Spend => ({
  usd: a.usd === null && b.usd === null ? null : (a.usd ?? 0) + (b.usd ?? 0),
  said: a.said + b.said,
  sessions: a.sessions + b.sessions,
});

/** A row for each project, the one that cost the most first, and the sums below. */
export function costTable(page: CostPage, known: (projectId: string) => boolean = () => true): { rows: CostRow[]; sum: CostRow } {
  const by = new Map<string, Spend[]>();
  for (const c of page.costs) {
    const id = c.projectId && known(c.projectId) ? c.projectId : "";
    const n = page.weeks.indexOf(c.week);
    if (n < 0) continue;
    const row = by.get(id) ?? page.weeks.map(() => NONE);
    row[n] = add(row[n], c);
    by.set(id, row);
  }
  const rows = [...by]
    .map(([projectId, weeks]) => ({ projectId, weeks, total: weeks.reduce(add, NONE) }))
    .sort((a, b) => (b.total.usd ?? -1) - (a.total.usd ?? -1) || b.total.sessions - a.total.sessions);
  const weeks = page.weeks.map((_, n) => rows.reduce((s, r) => add(s, r.weeks[n]), NONE));
  return { rows, sum: { projectId: "", weeks, total: weeks.reduce(add, NONE) } };
}
