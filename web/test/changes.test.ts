import { expect, test } from "bun:test";
import { by, byDay, diffs, said } from "../src/data/changes";
import { buildExport, toCsv } from "../src/data/export";
import type { Repository } from "../src/data/repo";
import type { Change, ExportPart } from "../src/data/types";

const change = (c: Partial<Change>): Change => ({
  id: "1",
  at: "2026-12-21T18:30:00.000Z",
  memberId: "m",
  via: "app",
  agent: "",
  sessionId: null,
  kind: "task",
  action: "changed",
  projectId: "p",
  fromProjectId: null,
  issueId: "i",
  itemId: "i",
  key: "TIDE-1",
  title: "Pump",
  fields: [],
  ...c,
});
const line = (c: Partial<Change>, own = false) => Object.values(said(change(c), own)).filter(Boolean).join(" ");

test("an entry reads as a sentence", () => {
  expect(line({ action: "created" })).toBe("created TIDE-1");
  expect(line({ action: "created" }, true)).toBe("created it");
  expect(line({ fromProjectId: "q" })).toBe("moved TIDE-1");
  expect(line({ kind: "note", action: "created" })).toBe("added a note to TIDE-1");
  expect(line({ kind: "log", action: "created" }, true)).toBe("added a work log entry");
  expect(line({ kind: "block", action: "created" })).toBe("made TIDE-1 block");
  expect(line({ kind: "block", action: "deleted" }, true)).toBe("stopped it blocking");
  expect(line({ kind: "track", action: "deleted" })).toBe("deleted the track");
  expect(line({ kind: "import", action: "imported" })).toBe("imported");
  expect(line({ kind: "link", action: "changed" })).toBe("edited a link on TIDE-1");
  expect(line({ kind: "link", action: "changed", key: "" })).toBe("edited links");
});

test("values read as they do elsewhere in the app", () => {
  const d = diffs(
    change({
      fields: [
        { field: "status", from: "ready", to: "needs_you" },
        { field: "track", from: null, to: "Hull" },
        { field: "doneWhen", from: [], to: [{ text: "Holds water", evidence: "photo" }, { text: "Quiet", evidence: null }] },
      ],
    }),
  );
  expect(d[0]).toEqual({ label: "status", from: "Ready", to: "Needs you", long: false });
  expect(d[1].from).toBe("none");
  expect(d[2]).toEqual({ label: "Done when", from: "none", to: "✓ Holds water: photo\n○ Quiet", long: true });
  // A new task has no "none → Ready".
  expect(diffs(change({ action: "created", fields: [{ field: "status", from: null, to: "ready" }] }))[0].from).toBe("");
});

test("who did it", () => {
  const name = (id: string) => (id === "m" ? "Ada" : undefined);
  expect(by(change({}), name)).toBe("Ada");
  expect(by(change({ via: "agent", agent: "Claude Code" }), name)).toBe("Claude Code");
  expect(by(change({ memberId: null, via: "system" }), name)).toBe("Stephen (automatic)");
});

test("days are the reader's days", () => {
  const list = [change({ id: "b" }), change({ id: "a", at: "2026-12-21T16:30:00.000Z" })];
  expect(byDay(list, "UTC").map((d) => d.day)).toEqual(["2026-12-21"]);
  expect(byDay(list, "Asia/Bangkok").map((d) => [d.day, d.changes.length])).toEqual([["2026-12-22", 1], ["2026-12-21", 1]]);
});

test("CSV quotes what needs it and never carries a formula", () => {
  expect(toCsv([["a,b", 'say "hi"', "two\nlines", null, -3], ["=1+1", "+66", "-x", "@me", ["a"]]])).toBe(
    '\ufeff"a,b","say ""hi""","two\nlines",,-3\r\n\'=1+1,\'+66,\'-x,\'@me,"[""a""]"\r\n',
  );
});

/** Two items a page, as if the API had cut them. */
const paged = (parts: Partial<Record<ExportPart, { id: string }[]>>, asked: string[] = []) =>
  ({
    exportPart: async (part: ExportPart, project?: string, after?: string) => {
      asked.push(`${part} ${project ?? "all"}`);
      const all = parts[part] ?? [];
      const from = after ? all.findIndex((x) => x.id === after) + 1 : 0;
      const items = all.slice(from, from + 2);
      return { items, next: from + 2 < all.length ? items[1].id : null };
    },
  }) as unknown as Repository;
const now = new Date("2026-12-23T09:00:00Z");

test("a JSON export has every page of every part", async () => {
  const tasks = ["1", "2", "3", "4", "5"].map((id) => ({ id }));
  const asked: string[] = [];
  const f = await buildExport(paged({ tasks }, asked), "json", { project: { id: "p", key: "TIDE" }, users: [], now });
  expect(f.name).toBe("stephen-tide-2026-12-23.json");
  const doc = JSON.parse(f.text);
  expect(doc.tasks).toEqual(tasks);
  expect(doc.history).toEqual([]);
  expect(asked.every((a) => a.endsWith(" p"))).toBe(true);
});

test("a history CSV has a line per field, oldest first", async () => {
  const history = [
    change({ id: "2", at: "2026-12-22T00:00:00Z", fields: [{ field: "status", from: "ready", to: "doing" }, { field: "priority", from: "low", to: "high" }] }),
    change({ id: "1", via: "agent", agent: "Claude Code", kind: "note", action: "created", title: "Fits", projectId: "gone" }),
  ];
  const f = await buildExport(paged({ history, projects: [{ id: "p", name: "Tidepool" } as never] }), "history", { users: [{ id: "m", name: "Ada" } as never], now });
  expect(f.name).toBe("stephen-everything-history-2026-12-23.csv");
  const lines = f.text.trim().split("\r\n").slice(1);
  expect(lines).toEqual([
    "2026-12-21T18:30:00.000Z,(deleted),TIDE-1,note,created,Fits,,,,Claude Code,agent",
    "2026-12-22T00:00:00Z,Tidepool,TIDE-1,task,changed,Pump,status,ready,doing,Ada,app",
    "2026-12-22T00:00:00Z,Tidepool,TIDE-1,task,changed,Pump,priority,low,high,Ada,app",
  ]);
});

test("builds, in words that the build's name follows", () => {
  const build = (c: Partial<Change>, own = false) => line({ kind: "build", ...c }, own);
  expect(build({ action: "created" })).toBe("made TIDE-1 wait for");
  expect(build({ action: "created" }, true)).toBe("made it wait for");
  expect(build({ action: "deleted" }, true)).toBe("stopped it waiting for");
  const failed: Partial<Change> = { action: "changed", via: "github", fields: [{ field: "state", from: "running", to: "failed" }] };
  expect(build(failed)).toBe("says a build for TIDE-1 failed:");
  expect(diffs(change({ kind: "build", ...failed }))).toEqual([]);
});
