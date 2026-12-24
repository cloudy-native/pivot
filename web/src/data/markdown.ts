import { lexer, type Token, type Tokens } from "marked";

/**
 * Markdown as a tree of a few known tags. Agents write this text, so nothing
 * in it is trusted: HTML stays the text it was typed as, links lead only to
 * web and mail addresses, and an image is a link, so that opening a task
 * doesn't fetch anything from a stranger's server.
 */
export type Tag = "p" | "h4" | "ul" | "ol" | "li" | "blockquote" | "pre" | "code" | "hr" | "br" | "table" | "tr" | "th" | "td" | "strong" | "em" | "del" | "a";
export type Node = string | { tag: Tag; href?: string; start?: number; kids: Node[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: "\u00a0" };
const plain = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]!);

const el = (tag: Tag, kids: Node[] = []): Node => ({ tag, kids });
const link = (href: string, kids: Node[]): Node[] => (/^(https?:\/\/|mailto:)/i.test(href) ? [{ tag: "a", href, kids }] : kids);

function node(token: Token): Node[] {
  const t = token as Tokens.Generic;
  const kids = () => all(t.tokens ?? []);
  switch (t.type) {
    case "space":
    case "def":
      return [];
    case "paragraph":
      return [el("p", kids())];
    case "heading":
      return [el("h4", kids())];
    case "blockquote":
    case "strong":
    case "em":
    case "del":
      return [el(t.type as Tag, kids())];
    case "hr":
    case "br":
      return [el(t.type as Tag)];
    case "code":
      return [el("pre", [t.text])];
    case "codespan":
      return [el("code", [t.text])];
    case "link":
      return link(t.href, kids());
    case "image":
      return link(t.href, [t.text || t.href]);
    case "checkbox":
      return [t.checked ? "☑ " : "☐ "];
    case "list": {
      const l = t as Tokens.List;
      const items = l.items.map((i) => el("li", all(i.tokens)));
      return [{ tag: l.ordered ? "ol" : "ul", kids: items, ...(l.ordered && l.start !== 1 ? { start: Number(l.start) } : {}) }];
    }
    case "table": {
      const { header, rows } = t as Tokens.Table;
      const row = (tag: "th" | "td", cells: Tokens.TableCell[]) => el("tr", cells.map((c) => el(tag, all(c.tokens))));
      return [el("table", [row("th", header), ...rows.map((r) => row("td", r))])];
    }
    case "text":
      return t.tokens ? kids() : [plain(t.text)];
    case "escape":
      return [t.text];
    // HTML, and anything a later version of the parser adds: what was typed.
    default:
      return t.block ? [el("p", [t.raw.trimEnd()])] : [t.raw];
  }
}

const all = (ts: Token[]): Node[] => ts.flatMap(node);

export const parseMarkdown = (text: string): Node[] => all(lexer(text, { gfm: true, breaks: true }));
