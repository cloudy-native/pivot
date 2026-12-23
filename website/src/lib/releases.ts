import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Marked } from "marked";

export interface Release {
  version: string;
  /** Day released, YYYY-MM-DD. */
  date: string;
  /** One HTML string per bullet. */
  notes: string[];
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Notes come from pull request descriptions, so only plain formatting and web links get through.
const md = new Marked({
  renderer: {
    html: ({ text }) => escape(text),
    image: ({ text }) => escape(text),
    link({ href, tokens }) {
      const inner = this.parser.parseInline(tokens);
      return /^https:\/\//.test(href) ? `<a href="${escape(href)}">${inner}</a>` : inner;
    },
  },
});

/** Reads CHANGELOG.md: "## 1.2.0 (2026-12-23)" headings with bullets under them. */
export function parseReleases(changelog: string): Release[] {
  return changelog
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const [heading, ...lines] = part.trim().split("\n");
      const [, version, date] = /^(\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\)$/.exec(heading) ?? [];
      if (!version) throw new Error(`CHANGELOG.md: expected "## 1.2.3 (YYYY-MM-DD)", got "## ${heading}"`);
      const notes = lines.filter((l) => l.startsWith("- ")).map((l) => md.parseInline(l.slice(2)) as string);
      if (!notes.length) throw new Error(`CHANGELOG.md: ${version} has no notes`);
      return { version, date, notes };
    });
}

export const releases = () => parseReleases(readFileSync(join(process.cwd(), "../CHANGELOG.md"), "utf8"));
