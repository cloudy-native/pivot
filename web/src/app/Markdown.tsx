import { type Node, parseMarkdown } from "../data/markdown";

/** Built from elements and text alone, never from HTML. */
function dom(n: Node): globalThis.Node {
  if (typeof n === "string") return document.createTextNode(n);
  const e = document.createElement(n.tag);
  if (n.href) Object.assign(e, { href: n.href, target: "_blank", rel: "noopener noreferrer" });
  if (n.start !== undefined) (e as HTMLOListElement).start = n.start;
  e.append(...n.kids.map(dom));
  return e;
}

/** Text that people and agents write, with its Markdown shown. */
export function Markdown(props: { text: string; class?: string }) {
  return <div class={`md ${props.class ?? ""}`}>{parseMarkdown(props.text).map(dom) as never}</div>;
}
