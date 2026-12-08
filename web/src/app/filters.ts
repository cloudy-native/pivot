import { epicOf } from "../data/hierarchy";
import type { Issue, IssueType, Priority, Sprint, Status, User } from "../data/types";
import { PRIORITIES, STATUS_LABEL, STATUSES, TYPES } from "../data/types";

/**
 * Filter chips replace JQL. A chip is `field op values`; chips AND together,
 * values within a chip OR together. `parseQuery` turns plain English into chips.
 */

export type Field = "assignee" | "status" | "type" | "priority" | "epic" | "sprint" | "label" | "updated" | "text";
export interface Chip {
  id: string;
  field: Field;
  not: boolean;
  values: string[];
}

export const FIELD_LABEL: Record<Field, string> = {
  assignee: "Assignee",
  status: "Status",
  type: "Type",
  priority: "Priority",
  epic: "Epic",
  sprint: "Sprint",
  label: "Label",
  updated: "Updated",
  text: "Text",
};

const DAY = 86_400_000;
let seq = 0;
export const chip = (field: Field, values: string[], not = false): Chip => ({ id: `c${++seq}`, field, not, values });

interface Ctx {
  me: string;
  activeSprint: string | null;
  /** For the epic chip: a task's epic is its story's parent. */
  issues: Record<string, Issue>;
}

function matches(i: Issue, c: Chip, ctx: Ctx): boolean {
  const v = c.values;
  switch (c.field) {
    case "assignee":
      return v.some((x) => (x === "me" ? i.assigneeId === ctx.me : x === "none" ? !i.assigneeId : i.assigneeId === x));
    case "status":
      return v.includes(i.status);
    case "type":
      return v.includes(i.type);
    case "priority":
      return v.includes(i.priority);
    case "epic":
    {
      const e = epicOf(i, ctx.issues)?.id;
      return v.some((x) => (x === "none" ? !e : e === x));
    }
    case "sprint":
      return v.some((x) => (x === "active" ? i.sprintId === ctx.activeSprint : x === "none" ? !i.sprintId : i.sprintId === x));
    case "label":
      return v.some((x) => i.labels.includes(x));
    case "updated": {
      const age = Date.now() - Date.parse(i.updatedAt);
      return v.some((x) => (x === "week" ? age < 7 * DAY : x === "stale" ? age > 14 * DAY : true));
    }
    case "text": {
      const hay = `${i.key} ${i.summary} ${i.description}`.toLowerCase();
      return v.every((x) => hay.includes(x.toLowerCase()));
    }
  }
}

export function applyFilters(issues: Issue[], chips: Chip[], ctx: Ctx): Issue[] {
  if (!chips.length) return issues;
  return issues.filter((i) => chips.every((c) => c.values.length === 0 || matches(i, c, ctx) !== c.not));
}

// ---------- Display ----------

export interface Lookup {
  users: Record<string, User>;
  sprints: Record<string, Sprint>;
  issues: Record<string, Issue>;
}

export function valueLabel(field: Field, v: string, l: Lookup): string {
  switch (field) {
    case "assignee":
      return v === "me" ? "me" : v === "none" ? "Unassigned" : (l.users[v]?.name.split(" ")[0] ?? v);
    case "status":
      return STATUS_LABEL[v as Status] ?? v;
    case "epic":
      return v === "none" ? "No epic" : (l.issues[v]?.summary ?? v);
    case "sprint":
      return v === "active" ? "Current sprint" : v === "none" ? "Backlog" : (l.sprints[v]?.name ?? v);
    case "updated":
      return v === "week" ? "in last 7 days" : "over 14 days ago";
    case "text":
      return `“${v}”`;
    default:
      return v[0].toUpperCase() + v.slice(1);
  }
}

export function chipLabel(c: Chip, l: Lookup) {
  const vals = c.values.map((v) => valueLabel(c.field, v, l)).join(", ");
  if (c.field === "text") return `Text ${c.not ? "excludes" : "contains"} ${vals}`;
  if (c.field === "updated") return `Updated ${vals}`;
  return `${FIELD_LABEL[c.field]} ${c.not ? "is not" : "is"} ${vals || "…"}`;
}

/** All selectable values for a field, for the chip editor. */
export function fieldOptions(field: Field, l: Lookup): string[] {
  switch (field) {
    case "assignee":
      return ["me", "none", ...Object.keys(l.users)];
    case "status":
      return STATUSES;
    case "type":
      return TYPES.filter((t) => t !== "epic");
    case "priority":
      return PRIORITIES;
    case "epic":
      return [...Object.values(l.issues).filter((i) => i.type === "epic").map((i) => i.id), "none"];
    case "sprint":
      return ["active", ...Object.values(l.sprints).filter((s) => s.state !== "closed").map((s) => s.id), "none"];
    case "label":
      return [...new Set(Object.values(l.issues).flatMap((i) => i.labels))].sort();
    case "updated":
      return ["week", "stale"];
    case "text":
      return [];
  }
}

// ---------- Natural language → chips ----------

const STOP = new Set(
  "show me all the issues issue tickets ticket items item with for in on of and that are is a an what which find list filter to by any please get give whats what's there".split(
    " ",
  ),
);

/**
 * Deterministic English → chips. Stands in for the model call; the real
 * version returns the same Chip[] shape from a structured-output prompt.
 */
export function parseQuery(input: string, l: Lookup): Chip[] {
  let q = ` ${input.toLowerCase().replace(/[?.!,]/g, " ")} `;
  const out: Chip[] = [];
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    const m = q.match(re);
    if (!m) return false;
    fn(m);
    q = q.replace(re, " ");
    return true;
  };
  const add = (field: Field, values: string[], not = false) => {
    const ex = out.find((c) => c.field === field && c.not === not);
    if (ex) ex.values = [...new Set([...ex.values, ...values])];
    else out.push(chip(field, values, not));
  };

  q = q.replace(/\bshow me\b|\bgive me\b|\bget me\b/g, " ");

  // Assignee
  take(/\bunassigned\b|\bno(body| one|t) assigned\b/, () => add("assignee", ["none"]));
  take(/\b(assigned to me|my|mine)\b|\bme\b/, () => add("assignee", ["me"]));
  for (const u of Object.values(l.users)) {
    const first = u.name.split(" ")[0].toLowerCase();
    take(new RegExp(`\\b(assigned to )?${first}('s)?\\b`), () => add("assignee", [u.id]));
  }
  // Type
  take(/\bbugs?\b|\bdefects?\b/, () => add("type", ["bug"]));
  take(/\bstor(y|ies)\b/, () => add("type", ["story"]));
  take(/\btasks?\b/, () => add("type", ["task"]));
  // Priority
  take(/\b(urgent|critical|highest|blockers?|p0)\b/, () => add("priority", ["highest"]));
  take(/\b(high[- ]priority|important|high|p1)\b/, () => add("priority", ["highest", "high"]));
  take(/\b(low[- ]priority|low|minor)\b/, () => add("priority", ["low", "lowest"]));
  // Status
  take(/\b(in progress|doing|wip|started)\b/, () => add("status", ["in_progress"]));
  take(/\b(in review|reviewing|needs review)\b/, () => add("status", ["in_review"]));
  take(/\b(to ?do|not started)\b/, () => add("status", ["todo"]));
  take(/\b(not done|open|unfinished|remaining|left|incomplete)\b/, () => add("status", ["done"], true));
  take(/\b(done|finished|closed|completed|shipped)\b/, () => add("status", ["done"]));
  // Sprint
  take(/\bnext sprint\b/, () => {
    const next = Object.values(l.sprints).find((s) => s.state === "future");
    if (next) add("sprint", [next.id]);
  });
  take(/\b(this|current|active) sprint\b|\bsprint\b/, () => add("sprint", ["active"]));
  take(/\bbacklog\b|\bnot in (a )?sprint\b|\bunplanned\b/, () => add("sprint", ["none"]));
  // Updated
  take(/\b(stale|untouched|not updated|old|neglected)\b/, () => add("updated", ["stale"]));
  take(/\b(updated|changed|touched) (this week|recently|today)\b|\brecent(ly)?\b/, () => add("updated", ["week"]));
  // Labels
  take(/#([\w-]+)/, (m) => add("label", [m[1]]));
  // Epics: match distinctive words from epic names.
  for (const e of Object.values(l.issues).filter((i) => i.type === "epic")) {
    const words = e.summary.toLowerCase().split(/\W+/).filter((w) => w.length > 4 && w !== "budget");
    for (const w of words) {
      const stem = w.replace(/s$/, "");
      if (take(new RegExp(`\\b${stem}s?\\b( epic)?`), () => add("epic", [e.id]))) break;
    }
  }
  const labels = new Set(Object.values(l.issues).flatMap((i) => i.labels));
  for (const lab of labels) take(new RegExp(`\\b${lab}\\b`), () => add("label", [lab]));
  // Ignore bare type words already consumed; leftover words become a text chip.
  const rest = q
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w) && !["epic", "epics", "priority", "assigned"].includes(w));
  if (rest.length) add("text", [rest.join(" ")]);
  return out;
}

export const allTypes: IssueType[] = TYPES;
export const allPriorities: Priority[] = PRIORITIES;
