import type { Repository } from "./repo";
import type { Build, Change, Issue, Milestone, Project, Track, User } from "./types";
import { EXPORT_PARTS, type ExportPart } from "./types";

/**
 * A project, or everything, as a file. The API hands an export over in pages
 * (a Lambda reply is capped); this puts them together in the browser.
 */

export type ExportKind = "json" | "tasks" | "history";
export interface ExportFile {
  name: string;
  type: string;
  text: string;
}

async function gather(repo: Repository, part: ExportPart, project?: string): Promise<unknown[]> {
  const items: unknown[] = [];
  let after: string | undefined;
  do {
    const page = await repo.exportPart(part, project, after);
    items.push(...page.items);
    after = page.next ?? undefined;
  } while (after);
  return items;
}

export async function buildExport(
  repo: Repository,
  kind: ExportKind,
  opts: { project?: Pick<Project, "id" | "key">; users: User[]; now?: Date },
): Promise<ExportFile> {
  const id = opts.project?.id;
  const at = (opts.now ?? new Date()).toISOString();
  const stem = `stephen-${opts.project?.key.toLowerCase() ?? "everything"}`;
  const name = (what: string, ext: string) => `${stem}${what}-${at.slice(0, 10)}.${ext}`;
  const csv = (what: string, rows: unknown[][]) => ({ name: name(what, "csv"), type: "text/csv", text: toCsv(rows) });

  if (kind === "json") {
    const parts = await Promise.all(EXPORT_PARTS.map(async (p) => [p, await gather(repo, p, id)] as const));
    const doc = {
      format: "pivot-export",
      version: 1,
      exportedAt: at,
      members: opts.users.map(({ id, name }) => ({ id, name })),
      ...Object.fromEntries(parts),
    };
    return { name: name("", "json"), type: "application/json", text: `${JSON.stringify(doc, null, 2)}\n` };
  }

  // A moved task's history names projects outside this one, so all of them.
  const projects = new Map(((await gather(repo, "projects")) as Project[]).map((p) => [p.id, p.name]));
  if (kind === "tasks") {
    const [tasks, tracks, milestones] = (await Promise.all((["tasks", "tracks", "milestones"] as const).map((p) => gather(repo, p, id)))) as [
      (Issue & { blockedBy: string[]; builds?: Build[] })[],
      Track[],
      Milestone[],
    ];
    const names = new Map([...tracks, ...milestones].map((x) => [x.id, x.name]));
    tasks.sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
    return csv("-tasks", [
      ["Key", "Project", "Title", "Type", "Status", "Needs you at", "Step", "Priority", "Track", "Milestone", "Labels", "Done when", "Checks", "Checks with evidence", "Blocked by", "Resolution", "Created", "Updated", "Description"],
      ...tasks.map((t) => [
        t.key,
        projects.get(t.projectId),
        t.summary,
        t.type,
        t.status,
        t.needsWhere,
        t.needsStep,
        t.priority,
        t.trackId && names.get(t.trackId),
        t.milestoneId && names.get(t.milestoneId),
        t.labels.join(", "),
        t.doneWhen.map((c) => (c.evidence ? `${c.text} (${c.evidence})` : c.text)).join("\n"),
        t.doneWhen.length,
        t.doneWhen.filter((c) => c.evidence?.trim()).length,
        [...t.blockedBy, ...(t.builds ?? []).map((b) => b.name)].join(", "),
        t.resolution,
        t.createdAt,
        t.updatedAt,
        t.description,
      ]),
    ]);
  }

  const people = new Map(opts.users.map((u) => [u.id, u.name]));
  const history = (await gather(repo, "history", id)) as Change[];
  history.sort((a, b) => a.at.localeCompare(b.at));
  return csv("-history", [
    ["When", "Project", "Key", "What", "Action", "Title", "Field", "From", "To", "Who", "Through"],
    // A line per field, so a filter on "status" works.
    ...history.flatMap((c) =>
      (c.fields.length ? c.fields : [{ field: "", from: "", to: "" }]).map((f) => [
        c.at,
        c.projectId && (projects.get(c.projectId) ?? "(deleted)"),
        c.key,
        c.kind,
        c.action,
        c.title,
        f.field,
        f.from,
        f.to,
        c.agent || (c.memberId && people.get(c.memberId)),
        c.via,
      ]),
    ),
  ]);
}

/** RFC 4180, with a byte order mark so Excel reads it as UTF-8. */
export function toCsv(rows: unknown[][]): string {
  return `\ufeff${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return String(v);
  let s = typeof v === "string" ? v : JSON.stringify(v);
  // A spreadsheet would run a cell like =HYPERLINK(…) as a formula; the quote keeps it text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
