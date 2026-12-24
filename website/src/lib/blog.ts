import type { DocPage } from "./docs";

export interface Post extends DocPage {
  /** Day published, YYYY-MM-DD. */
  date: string;
}

/** Posts are Markdown in the repo's blog/ folder. Newest first. */
export const POSTS: Post[] = [
  {
    file: "how-pivot-is-built.md",
    href: "/blog/how-pivot-is-built/",
    label: "How Stephen is built",
    description: "The parts, the security choices, and what keeps one workspace's data apart from another's.",
    date: "2026-12-22",
  },
];

export const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
