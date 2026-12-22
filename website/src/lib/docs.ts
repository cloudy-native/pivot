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

/** Reading order, and the docs side panel. */
export const DOCS: DocPage[] = [
  { file: "guide.md", href: "/docs/", label: "Using Pivot", description: "A tour of Pivot: Home, projects, tasks, evidence, stages and shortcuts." },
  { file: "install.md", href: "/docs/install/", label: "Install Pivot", description: "Put Pivot in your own AWS account: what you need, the commands, updates and costs." },
  { file: "agents.md", href: "/docs/agents/", label: "Connect your agents", description: "Connect Claude Code, Cursor, Codex and other agents to Pivot over MCP." },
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

/** A link as written in docs/ -> where it goes on the website. */
export function siteLink(href: string): string {
  if (/^(https?:|mailto:|#|\/)/.test(href)) return href;
  const [path, hash = ""] = href.split(/(?=#)/);
  const page = DOCS.find((d) => d.file === path);
  if (page) return page.href + hash;
  if (/^\.\.\/skills\/?$/.test(path)) return `/skills/${hash}`;
  const target = join("docs", path);
  if (target.startsWith("..") || !existsSync(join(ROOT, target))) throw new Error(`docs link to a missing file: ${href}`);
  return `${REPO_URL}/blob/main/${target}${hash}`;
}

/** Pixel size of a lossy WebP, which is what web/scripts/doc-shots.mjs writes. */
export function webpSize(b: Buffer): [number, number] {
  const kind = b.toString("latin1", 12, 16);
  if (kind === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error(`unexpected WebP format: ${kind}`);
}

function image(tag: string): string {
  const src = /src="images\/([^"]+)"/.exec(tag)?.[1];
  if (!src) return tag;
  const [w, h] = webpSize(readFileSync(join(IMAGES_DIR, src)));
  // Screenshots are taken at 2x. A width in the Markdown wins.
  const width = Number(/width="(\d+)"/.exec(tag)?.[1] ?? w / 2);
  return tag
    .replace(/ width="\d+"/, "")
    .replace(/^<img /, `<img width="${width}" height="${Math.round((h * width) / w)}" loading="lazy" `);
}

export function renderDoc(file: string): Rendered {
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
        return `<a href="${siteLink(href)}">${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });
  const html = (md.parse(readFileSync(join(ROOT, "docs", file), "utf8")) as string)
    .replace(/<img [^>]*>/g, image)
    .replace(/(src|srcset)="images\//g, '$1="/docs/images/');
  return { title, html, sections };
}

export const imageFiles = () => readdirSync(IMAGES_DIR).filter((f) => f.endsWith(".webp"));
