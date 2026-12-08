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

const s = seed();
const data = {
  me: s.me,
  projects: s.projects,
  users: s.users,
  sprints: s.sprints.map((x) => ({ ...x, start: rel(x.start), end: rel(x.end) })),
  issues: s.issues.map((i) => ({ ...i, createdAt: rel(i.createdAt), updatedAt: rel(i.updatedAt) })),
  comments: s.comments.map((c) => ({ ...c, createdAt: rel(c.createdAt) })),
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
