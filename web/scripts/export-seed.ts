/**
 * Export the demo seed (src/data/seed.ts, the single source of truth) for the
 * server: services/db/seed/demo.json. Timestamps become millisecond offsets
 * from "today at 00:00", so the server can re-anchor them on every reseed.
 *
 *   bun scripts/export-seed.ts            # write
 *   bun scripts/export-seed.ts --check    # fail if the committed file is stale
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { seed } from "../src/data/seed.ts";

const out = fileURLToPath(new URL("../../services/db/seed/demo.json", import.meta.url));
const today = new Date();
today.setHours(0, 0, 0, 0);
const rel = (iso: string | null) => (iso === null ? null : Date.parse(iso) - today.getTime());
/** A YYYY-MM-DD date as whole days from today. */
const relDay = (d: string | null) =>
  d === null ? null : Math.round((Date.parse(d) - Date.parse(today.toISOString().slice(0, 10))) / 86_400_000);

const s = seed();
const data = {
  me: s.me,
  users: s.users,
  projects: s.projects.map((p) => ({
    ...p,
    stageAt: rel(p.stageAt),
    createdAt: rel(p.createdAt),
    activeAt: rel(p.activeAt),
    wakeOn: relDay(p.wakeOn),
  })),
  tracks: s.tracks,
  milestones: s.milestones.map((m) => ({ ...m, due: relDay(m.due) })),
  places: s.places,
  sessions: s.sessions.map((x) => ({ ...x, startedAt: rel(x.startedAt), endedAt: rel(x.endedAt) })),
  issues: s.issues.map((i) => ({ ...i, createdAt: rel(i.createdAt), updatedAt: rel(i.updatedAt) })),
  comments: s.comments.map((c) => ({ ...c, createdAt: rel(c.createdAt) })),
  artifacts: s.artifacts.map((a) => ({ ...a, createdAt: rel(a.createdAt), expiresAt: rel(a.expiresAt) })),
  dayPlan: s.dayPlan,
};
const json = JSON.stringify(data, null, 1) + "\n";

if (process.argv.includes("--check")) {
  if (readFileSync(out, "utf8") !== json) {
    console.error(`${out} is stale. Run: cd web && bun run seed:export`);
    process.exit(1);
  }
} else {
  writeFileSync(out, json);
  console.log(`wrote ${out}`);
}
