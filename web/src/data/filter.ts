import type { Issue, Milestone, Priority, Status } from "./types";
import { isOpen } from "./types";

/** What to show of a list of tasks; "" means any. */
export interface Filter {
  /** "open" is everything not done or dropped. */
  status: Status | "open" | "";
  priority: Priority | "";
  /** A milestone's name: projects each have their own, and the same name may recur. */
  milestone: string;
  label: string;
}

export const NO_FILTER: Filter = { status: "", priority: "", milestone: "", label: "" };

export const isFiltering = (f: Filter) => Object.values(f).some(Boolean);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether a task passes. Labels and milestone names match in any case. */
export function matches(i: Issue, f: Filter, milestones: Record<string, Milestone>): boolean {
  if (f.status === "open" ? !isOpen(i.status) : f.status && i.status !== f.status) return false;
  if (f.priority && i.priority !== f.priority) return false;
  if (f.milestone && !same(milestones[i.milestoneId ?? ""]?.name ?? "", f.milestone)) return false;
  return !f.label || i.labels.some((l) => same(l, f.label));
}

/** Each name once, whatever its case, in order. */
const names = (all: string[]) => [...new Map(all.filter(Boolean).map((x) => [x.toLowerCase(), x])).values()].sort((a, b) => a.localeCompare(b));

/** The milestones and labels these tasks use. A choice already made stays, even when its last task is gone. */
export function choices(issues: readonly Issue[], f: Filter, milestones: Record<string, Milestone>) {
  return {
    milestones: names([...issues.map((i) => milestones[i.milestoneId ?? ""]?.name ?? ""), f.milestone]),
    labels: names([...issues.flatMap((i) => i.labels), f.label]),
  };
}
