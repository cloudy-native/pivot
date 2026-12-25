import { todayIn } from "./rules";
import type { Change } from "./types";
import { PLACE_LABEL, STAGE_LABEL, STATUS_LABEL } from "./types";

/** The history in words, shared by every place that shows it. */

const NOUN: Record<Change["kind"], string> = {
  project: "the project",
  task: "",
  track: "the track",
  milestone: "the milestone",
  place: "the place",
  artifact: "the artifact",
  note: "a note",
  log: "a work log entry",
  link: "a link",
  block: "",
  build: "",
  token: "the agent token",
  import: "",
};
const FIELD: Record<string, string> = {
  stageNote: "stage note",
  wakeOn: "wake date",
  idleDays: "idle window",
  checkWarnings: "evidence warnings",
  notify: "notifications",
  needsWhere: "where it needs you",
  needsStep: "the step it needs from you",
  doneWhen: "Done when",
  supersededBy: "superseded by",
  expiresAt: "expiry",
};
/** Shown as before and after, not on one line. */
const LONG = ["description", "brief", "rules", "body", "doneWhen", "resolution"];

/**
 * What happened, as the words before and after the task's key: "made TIDE-1
 * block". In the task's own history (`own`) the task is "it", or left unsaid.
 */
export function said(c: Change, own = false): { lead: string; key: string; tail: string } {
  const n = NOUN[c.kind];
  const key = own ? "" : c.key;
  switch (c.kind) {
    case "note":
    case "log":
    case "link": {
      // A renamed repository: its links on many tasks, in one entry.
      if (!c.key) return { lead: "edited links", key: "", tail: "" };
      const [did, to] = c.action === "created" ? ["added", "to"] : c.action === "deleted" ? ["removed", "from"] : ["edited", "on"];
      return { lead: `${did} ${n}${own ? "" : ` ${to}`}`, key, tail: "" };
    }
    case "block": {
      const [did, tail] = c.action === "deleted" ? ["stopped", "blocking"] : ["made", "block"];
      return { lead: own ? `${did} it` : did, key, tail };
    }
    // The build's name follows.
    case "build": {
      if (c.action === "changed") return { lead: own ? "says a build" : "says a build for", key, tail: `${c.fields[0]?.to}:` };
      const [did, tail] = c.action === "deleted" ? ["stopped", "waiting for"] : ["made", "wait for"];
      return { lead: own ? `${did} it` : did, key, tail };
    }
    case "task": {
      const did = c.action === "changed" && c.fromProjectId ? "moved" : c.action;
      return { lead: own ? `${did} it` : did, key, tail: "" };
    }
    default:
      return { lead: n ? `${c.action} ${n}` : c.action, key: "", tail: "" };
  }
}

/** A value as people read it. */
export function shown(field: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "none";
  if (field === "status") return STATUS_LABEL[v as keyof typeof STATUS_LABEL] ?? String(v);
  if (field === "stage") return STAGE_LABEL[v as keyof typeof STAGE_LABEL] ?? String(v);
  if (field === "kind") return PLACE_LABEL[v as keyof typeof PLACE_LABEL] ?? String(v);
  if (field === "doneWhen" && Array.isArray(v)) return v.map((c) => `${c.evidence ? "✓" : "○"} ${c.text}${c.evidence ? `: ${c.evidence}` : ""}`).join("\n") || "none";
  if (Array.isArray(v)) return v.join(", ") || "none";
  if (typeof v === "boolean") return v ? "on" : "off";
  return typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k}: ${x}`).join(", ") || "none" : String(v);
}

export interface Diff {
  label: string;
  from: string;
  to: string;
  /** Too long for one line. */
  long: boolean;
}

/** What to show under an entry. A new thing's first values go without a "from". */
export function diffs(c: Change): Diff[] {
  // The words say how a build ended.
  if (c.kind === "build") return [];
  // A link without a title is named by its address already.
  return c.fields.filter((f) => f.field !== "url" || f.to !== c.title).map((f) => {
    const [from, to] = [shown(f.field, f.from), shown(f.field, f.to)];
    return {
      label: FIELD[f.field] ?? f.field,
      from: f.from === null && c.action !== "changed" ? "" : from,
      to,
      long: LONG.includes(f.field) || from.length + to.length > 160,
    };
  });
}

/** Who did it: a person's name, or the agent's. */
export function by(c: Change, nameOf: (id: string) => string | undefined): string {
  if (c.via === "agent") return c.agent || "An agent";
  if (c.via === "github") return "GitHub";
  return (c.memberId && nameOf(c.memberId)) || (c.via === "system" ? "Stephen (automatic)" : "Someone");
}

/** Entries under the day they happened, in this time zone; newest first, as they come. */
export function byDay(changes: readonly Change[], timeZone: string): { day: string; changes: Change[] }[] {
  const out: { day: string; changes: Change[] }[] = [];
  for (const c of changes) {
    const day = todayIn(timeZone, new Date(c.at));
    const last = out.at(-1);
    if (last?.day === day) last.changes.push(c);
    else out.push({ day, changes: [c] });
  }
  return out;
}
