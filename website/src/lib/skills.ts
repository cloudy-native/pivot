import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Publishes the repo's skills/ folder at the Agent Skills discovery address,
 * so `npx skills add https://pivot.dinsor.org` finds them:
 *
 *   /.well-known/agent-skills/index.json
 *   /.well-known/agent-skills/<name>/SKILL.md
 *
 * Installers refuse a file whose bytes don't match its digest in the index, so
 * both come from the same read. Spec: https://schemas.agentskills.io/discovery/0.2.0/schema.json
 */
export const SKILLS_BASE = ".well-known/agent-skills";
// The build bundles this file, so import.meta.url is no guide: scripts run from website/.
const SKILLS_DIR = join(process.cwd(), "../skills");

/** Site path -> file content. */
export function skillFiles(dir = SKILLS_DIR): Map<string, string> {
  const files = new Map<string, string>();
  const skills = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .map((folder) => {
      const extra = readdirSync(join(dir, folder)).filter((f) => f !== "SKILL.md");
      // A skill-md entry is one file; anything beside it would silently not be installed.
      if (extra.length) throw new Error(`skills/${folder} has ${extra.join(", ")}: only SKILL.md is published`);
      const text = readFileSync(join(dir, folder, "SKILL.md"), "utf8");
      const head = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
      const field = (k: string) => new RegExp(`^${k}: (.+)$`, "m").exec(head)?.[1].trim();
      const description = field("description");
      if (field("name") !== folder || !description) throw new Error(`skills/${folder}/SKILL.md needs name: ${folder} and a description`);
      const path = `${SKILLS_BASE}/${folder}/SKILL.md`;
      files.set(path, text);
      return { name: folder, type: "skill-md", description, url: `/${path}`, digest: `sha256:${createHash("sha256").update(text).digest("hex")}` };
    });
  const index = { $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills };
  files.set(`${SKILLS_BASE}/index.json`, `${JSON.stringify(index, null, 2)}\n`);
  return files;
}
