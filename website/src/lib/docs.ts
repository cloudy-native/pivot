import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Marked } from "marked";
import { REPO_URL } from "../../../site";

/**
 * The docs are written once, as Markdown in the repo's docs/ folder that also
 * reads well on GitHub. This turns a file into a page: heading ids (GitHub's
 * rule, so in-page links work in both places), links between files into links
 * between pages, and image sizes.
 */
const ROOT = join(process.cwd(), "..");
export const IMAGES_DIR = join(ROOT, "docs/images");

export interface DocPage {
  /** File in docs/. */
  file: string;
  href: string;
  label: string;
  description: string;
}

/** Reading order, and the docs side panel, where each stands under the heading `group`. */
export const DOCS: (DocPage & { group: string })[] = [
  { group: "Start", file: "guide.md", href: "/docs/", label: "Using Stephen", description: "What Stephen is made of, the Home screen you start on, and where to read more." },
  { group: "Start", file: "words.md", href: "/docs/words/", label: "The words Stephen uses", description: "What project, track, task, milestone, place, artifact, session, check and claim mean in Stephen, with pictures." },
  { group: "Start", file: "install.md", href: "/docs/install/", label: "Install Stephen", description: "Put Stephen in your own AWS account: what you need, the commands, updates and costs." },
  { group: "Work with it", file: "tasks.md", href: "/docs/tasks/", label: "Projects and tasks", description: "The task list, the board, what a task waits for, finishing work with evidence, and a project's brief and rules." },
  { group: "Work with it", file: "milestones.md", href: "/docs/milestones/", label: "Milestones", description: "When a milestone is worth having, how to set a good one, and what to do when it slips." },
  { group: "Work with it", file: "stages.md", href: "/docs/stages/", label: "Ideas, stages and the Shelf", description: "The stages of a project from idea to retired, and how to pause one and bring it back." },
  { group: "Work with it", file: "history.md", href: "/docs/history/", label: "History and cost", description: "See what your agents did, who changed what, and what each session cost." },
  { group: "Work with it", file: "devices.md", href: "/docs/devices/", label: "Phone, notifications and keyboard", description: "Hear when an agent needs you, answer from your phone, and do everything from the keyboard." },
  { group: "Work with it", file: "import-export.md", href: "/docs/import-export/", label: "Import and export", description: "Bring work in from Jira, GitHub or Linear, and take your data out as JSON or CSV." },
  { group: "GitHub", file: "github.md", href: "/docs/github/", label: "Connect GitHub", description: "Show pull requests, builds and releases on your tasks: set it up, what Stephen may read, and reconnecting." },
  { group: "GitHub", file: "github-cases.md", href: "/docs/github-cases/", label: "GitHub, case by case", description: "Seven use cases, each with a drawing: who does what between you, your agents, GitHub and Stephen, and which tasks wait." },
  { group: "Agents", file: "agents.md", href: "/docs/agents/", label: "Connect your agents", description: "Connect Claude Code, Cursor, Codex and other agents to Stephen over MCP." },
  { group: "Agents", file: "agent-tools.md", href: "/docs/agent-tools/", label: "Tools and command line", description: "Every MCP tool, resource and prompt Stephen offers agents, and the stephen command for scripts and CI." },
  { group: "Agents", file: "skills.md", href: "/docs/skills/", label: "Skills by example", description: "A conversation and a picture for each Stephen agent skill: standup, check-in, capture, plan my day, wrap up and more." },
  { group: "Help", file: "troubleshooting.md", href: "/docs/troubleshooting/", label: "Fix a problem", description: "What to do when an agent can't connect, GitHub doesn't move a task, or a notification doesn't come." },
];

export interface Rendered {
  title: string;
  html: string;
  sections: { id: string; label: string }[];
}

export const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/<[^>]+>|&[a-z#0-9]+;/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

/** A link as written in a Markdown file in `dir` -> where it goes on the website. */
export function siteLink(href: string, dir = "docs"): string {
  if (/^(https?:|mailto:|#|\/)/.test(href)) return href;
  const [path, hash = ""] = href.split(/(?=#)/);
  const target = join(dir, path);
  const page = DOCS.find((d) => join("docs", d.file) === target);
  if (page) return page.href + hash;
  if (/^skills\/?$/.test(target)) return `/skills/${hash}`;
  if (target === "CHANGELOG.md") return `/releases/${hash}`;
  if (target.startsWith("..") || !existsSync(join(ROOT, target))) throw new Error(`${dir} link to a missing file: ${href}`);
  return `${REPO_URL}/blob/main/${target}${hash}`;
}

/** Pixel size of a lossy WebP, which is what web/scripts/doc-shots.mjs writes. */
export function webpSize(b: Buffer): [number, number] {
  const kind = b.toString("latin1", 12, 16);
  if (kind === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error(`unexpected WebP format: ${kind}`);
}

/** Size of a diagram, from its viewBox. */
export function svgSize(svg: string): [number, number] {
  const box = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!box) throw new Error("SVG without a viewBox that starts at 0 0");
  return [Number(box[1]), Number(box[2])];
}

/** Size of a picture in docs/images. */
export function imageSize(file: string): [number, number] {
  const bytes = readFileSync(join(IMAGES_DIR, file));
  return file.endsWith(".svg") ? svgSize(bytes.toString("utf8")) : webpSize(bytes);
}

function image(tag: string): string {
  const src = /src="images\/([^"]+)"/.exec(tag)?.[1];
  if (!src) return tag;
  const [w, h] = imageSize(src);
  // Screenshots are taken at 2x. A width in the Markdown wins.
  const width = Number(/width="(\d+)"/.exec(tag)?.[1] ?? w / 2);
  return tag
    .replace(/ width="\d+"/, "")
    .replace(/^<img /, `<img width="${width}" height="${Math.round((h * width) / w)}" loading="lazy" `);
}

/** The other version of a picture, for phones. Its size keeps the page from jumping when it loads. */
function source(tag: string): string {
  const file = /srcset="images\/([^"]+)"/.exec(tag)?.[1];
  if (!file) return tag;
  const [w, h] = imageSize(file);
  return tag.replace(/^<source /, `<source width="${w}" height="${Math.round(h)}" `);
}

export function renderDoc(file: string, dir = "docs"): Rendered {
  const sections: Rendered["sections"] = [];
  let title = "";
  const md = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const inner = this.parser.parseInline(tokens);
        const id = slug(text.replace(/`/g, ""));
        if (depth === 1) title = text;
        if (depth === 2) sections.push({ id, label: text.replace(/`/g, "") });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      link({ href, tokens }) {
        return `<a href="${siteLink(href, dir)}">${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });
  // A post in blog/ names its pictures from there, so they also show on GitHub.
  const html = (md.parse(readFileSync(join(ROOT, dir, file), "utf8")) as string)
    .replace(/(src|href)="\.\.\/docs\/images\//g, '$1="images/')
    .replace(/<img [^>]*>/g, image)
    .replace(/<source [^>]*>/g, source)
    .replace(/(src|srcset|href)="images\//g, '$1="/docs/images/');
  return { title, html, sections };
}

export const imageFiles = () => readdirSync(IMAGES_DIR).filter((f) => /\.(webp|svg|mp4)$/.test(f));
