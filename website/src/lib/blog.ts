import type { DocPage } from "./docs";

export interface Post extends DocPage {
  /** Day published, YYYY-MM-DD. */
  date: string;
  /** Day of the last change worth telling a reader about, YYYY-MM-DD. */
  updated?: string;
}

/** Posts are Markdown in the repo's blog/ folder. Newest first. */
export const POSTS: Post[] = [
  {
    file: "how-stephen-is-built.md",
    href: "/blog/how-stephen-is-built/",
    label: "How Stephen is built",
    description: "The parts, the security choices, and what keeps one workspace's data apart from another's.",
    date: "2026-12-22",
    updated: "2026-12-24",
  },
];

export const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
