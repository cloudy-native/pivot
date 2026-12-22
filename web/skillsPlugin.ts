import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/**
 * Publishes the repo's skills/ folder at the Agent Skills discovery address,
 * so `npx skills add https://<your-pivot>` finds them:
 *
 *   /.well-known/agent-skills/index.json
 *   /.well-known/agent-skills/<name>/SKILL.md
 *
 * Installers refuse a file whose bytes don't match its digest in the index, so
 * both come from the same read. Spec: https://schemas.agentskills.io/discovery/0.2.0/schema.json
 */
export const SKILLS_BASE = ".well-known/agent-skills";
const SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url));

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

export function publishSkills(): Plugin {
  return {
    name: "pivot-skills",
    generateBundle() {
      for (const [fileName, source] of skillFiles()) this.emitFile({ type: "asset", fileName, source });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0].slice(1);
        const body = path.startsWith(`${SKILLS_BASE}/`) ? skillFiles().get(path) : undefined;
        if (body === undefined) return next();
        res.setHeader("Content-Type", path.endsWith(".json") ? "application/json" : "text/markdown; charset=utf-8");
        res.end(body);
      });
    },
  };
}
