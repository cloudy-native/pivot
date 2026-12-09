import type { Issue, IssueType } from "./types";
import { TYPES } from "./types";

/**
 * Work hierarchy: epic → story → task or bug. Orphans are allowed; the wrong
 * level is not. Mirrors the trigger in services/db/migrations/0002_hierarchy.sql
 * (same messages), so the SPA rejects a bad edit before it is sent.
 */

/** The parent type each type needs; null: cannot have a parent. */
export const PARENT_TYPE: Record<IssueType, IssueType | null> = { epic: null, story: "epic", task: "story", bug: "story" };
/** Types that may sit under each type. */
export const CHILD_TYPES: Record<IssueType, IssueType[]> = { epic: ["story"], story: ["task", "bug"], task: [], bug: [] };

const an = (t: IssueType) => (t === "epic" ? "an epic" : `a ${t}`);

type Lookup = Record<string, Issue | undefined>;

/** Why `next` (an issue after an edit) breaks the hierarchy, or null if it doesn't. */
export function hierarchyError(next: Pick<Issue, "id" | "key" | "type" | "parentId" | "projectId">, issues: Lookup, prevType?: IssueType): string | null {
  if (next.parentId) {
    const want = PARENT_TYPE[next.type];
    if (!want) return "An epic can't have a parent";
    const parent = issues[next.parentId];
    if (!parent) return "Parent issue not found";
    if (parent.type !== want) return `A ${next.type}'s parent must be ${an(want)}`;
    if (parent.projectId !== next.projectId) return "The parent must be in the same project";
  }
  if (prevType && prevType !== next.type) {
    for (const c of Object.values(issues))
      if (c && c.parentId === next.id && PARENT_TYPE[c.type] !== next.type)
        return `${next.key} has child issues, so it must stay ${an(prevType)}`;
  }
  return null;
}

/**
 * Types `i` may switch to without breaking the hierarchy: under a story only
 * task ↔ bug, under an epic only story, with children it keeps its type, and
 * an orphan with no children may be anything. Always includes the current type.
 */
export function allowedTypes(i: Pick<Issue, "id" | "key" | "type" | "parentId" | "projectId">, issues: Lookup): IssueType[] {
  return TYPES.filter((t) => t === i.type || !hierarchyError({ ...i, type: t }, issues, i.type));
}

/** Ancestors, nearest last: [epic, story] for a task. */
export function ancestors(i: Issue, issues: Lookup): Issue[] {
  const out: Issue[] = [];
  let p = i.parentId ? issues[i.parentId] : undefined;
  while (p && out.length < 3) {
    out.unshift(p);
    p = p.parentId ? issues[p.parentId] : undefined;
  }
  return out;
}

/** The epic an issue rolls up to (itself for an epic). */
export function epicOf(i: Issue, issues: Lookup): Issue | undefined {
  if (i.type === "epic") return i;
  return ancestors(i, issues).find((a) => a.type === "epic");
}
