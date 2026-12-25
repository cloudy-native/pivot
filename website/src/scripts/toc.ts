/** Docs side panel: mark the section being read as the page scrolls. */
const links = [...document.querySelectorAll<HTMLAnchorElement>(".toc .sections a")];
const offset = (a: HTMLAnchorElement) => document.getElementById(decodeURIComponent(a.hash.slice(1)))!.getBoundingClientRect().top;
/** A section just clicked stays marked while its heading shows: the last ones can't scroll to the top. */
let clicked: HTMLAnchorElement | undefined;

function mark() {
  if (clicked && !(offset(clicked) >= -4 && offset(clicked) < innerHeight)) clicked = undefined;
  // Reading line near the top, sliding to the bottom over the last screenful so the final sections get their turn.
  const left = document.documentElement.scrollHeight - scrollY - innerHeight;
  const line = Math.max(100, innerHeight - left);
  const active = clicked ?? links.filter((a) => offset(a) <= line).at(-1) ?? links[0];
  for (const a of links) a === active ? a.setAttribute("aria-current", "location") : a.removeAttribute("aria-current");
}

/** A panel taller than the window sticks by its end, so the last pages can be reached. */
const panel = document.querySelector<HTMLElement>(".toc")!;
const stick = () => (panel.style.top = `${Math.min(16, innerHeight - panel.offsetHeight - 16)}px`);

for (const a of links) a.addEventListener("click", () => ((clicked = a), mark()));
addEventListener("scroll", mark, { passive: true });
addEventListener("resize", () => (stick(), mark()));
stick();
mark();
