/**
 * Cuts a release from the pull requests merged since the last one: writes
 * CHANGELOG.md and VERSION. .github/workflows/release.yml runs it daily,
 * commits the result and tags it.
 *
 *   bun scripts/release.ts [auto|patch|minor|major]
 *   bun scripts/release.ts notes          the newest release's notes, for the GitHub release
 *
 * Needs `gh` signed in, and the full git history.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Bump = "auto" | "patch" | "minor" | "major";
export interface Pull {
  title: string;
  body: string | null;
}

/** Numbers of the pull requests merged by these commits, oldest first. `log` has one subject per line, newest first. */
export function pullNumbers(log: string): number[] {
  const found = log.split("\n").flatMap((s) => /^Merge pull request #(\d+) /.exec(s)?.[1] ?? / \(#(\d+)\)$/.exec(s)?.[1] ?? []);
  return [...new Set(found.map(Number))].reverse();
}

/**
 * The bullets under "## Release notes" in a pull request. "None" means nothing
 * a user would notice. Without the section, the title stands in.
 */
export function pullNotes({ title, body }: Pull): string[] {
  const lines = (body ?? "").replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^#+\s*release notes?\s*$/i.test(l));
  if (start >= 0) {
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^(#+\s|---\s*$)/.test(l));
    const section = (end < 0 ? rest : rest.slice(0, end)).map((l) => l.trim()).filter(Boolean);
    if (/^([-*]\s+)?(none|n\/a)(\.|$)/i.test(section[0] ?? "")) return [];
    const notes: string[] = [];
    for (const line of section) {
      const bullet = /^[-*]\s+(.+)$/.exec(line)?.[1];
      if (bullet) notes.push(bullet);
      else if (notes.length) notes[notes.length - 1] += ` ${line}`;
      else notes.push(line);
    }
    if (notes.length) return notes;
  }
  return [title.replace(/\s*\([A-Z]+-\d+(,\s*[A-Z]+-\d+)*\)$/, "")];
}

/** Auto: a release of nothing but fixes is a patch, anything else is a minor. Major is always a person's choice. */
export function nextVersion(version: string, notes: string[], bump: Bump = "auto"): string {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  if (!parts) throw new Error(`bad version: ${version}`);
  const [major, minor, patch] = parts;
  const kind = bump === "auto" ? (notes.every((n) => /^fix/i.test(n)) ? "patch" : "minor") : bump;
  if (kind === "major") return `${major + 1}.0.0`;
  return kind === "minor" ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/** Puts a release above the others. */
export function addRelease(changelog: string, version: string, date: string, notes: string[]): string {
  const at = changelog.indexOf("\n## ") + 1;
  if (!at) throw new Error("CHANGELOG.md has no releases");
  return `${changelog.slice(0, at)}## ${version} (${date})\n\n${notes.map((n) => `- ${n}`).join("\n")}\n\n${changelog.slice(at)}`;
}

export const latestNotes = (changelog: string) => changelog.split(/^## .*$/m)[1].trim();

function main(arg = "auto") {
  const root = join(import.meta.dir, "..");
  const file = (name: string) => join(root, name);
  const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
  const changelog = readFileSync(file("CHANGELOG.md"), "utf8");
  if (arg === "notes") return console.log(latestNotes(changelog));
  if (!["auto", "patch", "minor", "major"].includes(arg)) throw new Error(`unknown release: ${arg}`);

  const since = run("git", "log", "-1", "--format=%H", "--", "VERSION");
  const pulls = pullNumbers(run("git", "log", "--format=%s", `${since}..HEAD`));
  const notes = pulls.flatMap((n) => pullNotes(JSON.parse(run("gh", "api", `repos/{owner}/{repo}/pulls/${n}`)) as Pull));
  if (!notes.length) return console.log("Nothing to release.");

  const version = nextVersion(readFileSync(file("VERSION"), "utf8").trim(), notes, arg as Bump);
  writeFileSync(file("CHANGELOG.md"), addRelease(changelog, version, new Date().toISOString().slice(0, 10), notes));
  writeFileSync(file("VERSION"), `${version}\n`);
  console.log(`Stephen ${version}: ${notes.length} notes from ${pulls.length} pull requests`);
}

if (import.meta.main) main(process.argv[2]);
