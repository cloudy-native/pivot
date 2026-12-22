import type { DayPlan, Issue } from "../data/types";

/**
 * Motion for changes that arrive from elsewhere (an agent, another device): a
 * new task lands with a splash, a moved one whooshes to its new place, and the
 * rows around them slide aside. Your own changes don't animate; you made them.
 *
 * Everything runs on the Web Animations API and cleans up after itself, so
 * layout, clicks and typing are never affected.
 */

interface State {
  issues: Record<string, Issue>;
  plan: DayPlan | null;
}

/** Which tasks are new, and which are in a different place. */
export function changedTasks(old: State, next: State): { added: string[]; moved: string[] } {
  const slot = (s: State) => new Map(s.plan?.items.map((x) => [x.issueId, x.slot]));
  const [was, is] = [slot(old), slot(next)];
  const place = (i: Issue) => [i.projectId, i.status, i.trackId, i.status === "needs_you" ? i.needsWhere : null].join("|");
  const added: string[] = [];
  const moved: string[] = [];
  for (const i of Object.values(next.issues)) {
    const o = old.issues[i.id];
    if (!o) added.push(i.id);
    else if (place(o) !== place(i) || was.get(i.id) !== is.get(i.id)) moved.push(i.id);
  }
  return { added, moved };
}

/** After a long time away, a few are enough to notice. */
const MOST = 6;
const EASE = "cubic-bezier(.2, .8, .2, 1)";

type Rects = Map<string, { el: HTMLElement; r: DOMRect }[]>;

function measure(): Rects {
  const out: Rects = new Map();
  for (const el of document.querySelectorAll<HTMLElement>("main [data-nav]")) {
    const id = el.dataset.nav!;
    out.set(id, [...(out.get(id) ?? []), { el, r: el.getBoundingClientRect() }]);
  }
  return out;
}

const centre = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

/** On screen and not under the task panel or a dialog. */
function inSight({ el, r }: { el: HTMLElement; r: DOMRect }) {
  const c = centre(r);
  const top = document.elementFromPoint(c.x, c.y);
  return !!top && el.contains(top);
}

/** Run `update` (which must render at once) and animate what it changed. */
export function animateChanges(old: State, next: State, update: () => void) {
  if (document.visibilityState === "hidden") return update();
  const { added, moved } = changedTasks(old, next);
  const before = measure();
  const wasInSight = new Set(moved.filter((id) => before.get(id)?.some(inSight)));
  update();
  const after = measure();
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Decide everything first: elements in motion are not where they will be.
  const sight = new Set([...added, ...moved].flatMap((id) => (after.get(id) ?? []).filter(inSight)));
  const seen = (ids: string[]) => ids.filter((id) => after.get(id)?.some((x) => sight.has(x)));
  const splashes = seen(added).slice(0, MOST);
  const whooshes = seen(moved).slice(0, MOST);
  const gone = moved.filter((id) => wasInSight.has(id) && !after.has(id)).slice(0, MOST);
  const busy = new Set([...added, ...moved]);

  if (!calm)
    for (const [id, now] of after) {
      const was = before.get(id);
      if (busy.has(id) || was?.length !== now.length) continue;
      now.forEach(({ el, r }, k) => slide(el, was[k].r, r));
    }
  for (const id of splashes) for (const x of after.get(id)!) if (sight.has(x)) calm ? glow(x.r) : splash(x.el, x.r);
  for (const id of whooshes) {
    const from = [...(before.get(id) ?? [])];
    for (const x of after.get(id)!) {
      const near = nearest(from, x.r);
      const was = near < 0 ? null : from.splice(near, 1)[0].r;
      if (!sight.has(x)) continue;
      if (calm || (was && Math.hypot(was.left - x.r.left, was.top - x.r.top) < 4)) glow(x.r);
      else whoosh(x.el, was, x.r);
    }
  }
  if (!calm) for (const id of gone) streak(before.get(id)![0].r, { x: 160, y: 0 });
}

function nearest(from: { r: DOMRect }[], to: DOMRect) {
  let best = -1;
  let d = Infinity;
  from.forEach(({ r }, k) => {
    const n = Math.hypot(r.left - to.left, r.top - to.top);
    if (n < d) [best, d] = [k, n];
  });
  return best;
}

/** Make room, or close the gap. */
function slide(el: HTMLElement, was: DOMRect, now: DOMRect) {
  const [x, y] = [was.left - now.left, was.top - now.top];
  if (Math.abs(x) + Math.abs(y) < 1) return;
  el.animate({ transform: [`translate(${x}px, ${y}px)`, "none"] }, { duration: 320, easing: EASE });
}

/** Something drawn over the page for a moment. */
function overlay(cls: string, r: { left: number; top: number; width: number; height: number }) {
  const el = document.createElement("div");
  el.className = `fx ${cls}`;
  el.setAttribute("aria-hidden", "true");
  Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  document.body.append(el);
  return el;
}

function play(el: HTMLElement, frames: Keyframe[], opts: KeyframeAnimationOptions) {
  const a = el.animate(frames, { fill: "both", ...opts });
  const end = () => el.remove();
  a.finished.then(end, end);
}

/** The place it is in changed, not where that is on screen; or motion is off. */
function glow(r: DOMRect) {
  play(overlay("fx-glow", r), [{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration: 1100, easing: "ease-out" });
}

/** The task drops in: it dips and bobs, rings spread, drops fly up and fall. */
function splash(el: HTMLElement, r: DOMRect) {
  el.animate(
    [
      { transform: "translateY(-14px) scale(.96)", opacity: 0, easing: "cubic-bezier(.5, 0, .9, .5)" },
      { transform: "translateY(3px) scale(1.01, .94)", opacity: 1, offset: 0.25, easing: "ease-out" },
      { transform: "translateY(-2px) scale(1, 1.03)", offset: 0.5, easing: "ease-in-out" },
      { transform: "none", opacity: 1 },
    ],
    { duration: 700 },
  );
  const { x, y } = centre(r);
  const hit = 170;
  for (let k = 0; k < 3; k++) {
    const w = r.width * (0.7 + k * 0.2);
    const h = r.height * (1.3 + k * 0.45);
    const ring = overlay("fx-ring", { left: x - w / 2, top: y - h / 2, width: w, height: h });
    play(
      ring,
      [
        { transform: "scale(.1)", opacity: 1 },
        { opacity: 0.8, offset: 0.5 },
        { transform: "scale(1)", opacity: 0 },
      ],
      { duration: 750, delay: hit + k * 130, easing: "cubic-bezier(.1, .7, .3, 1)" },
    );
  }
  const drops = 14;
  for (let k = 0; k < drops; k++) {
    const side = (k / (drops - 1)) * 2 - 1;
    const size = 4 + Math.random() * 5;
    const drop = overlay("fx-drop", { left: x + side * r.width * 0.12 - size / 2, top: y - size / 2, width: size, height: size });
    const dx = side * (40 + Math.random() * Math.min(120, r.width * 0.25));
    const up = -(24 + Math.random() * 34) * (1.25 - Math.abs(side) * 0.6);
    // A thrown drop: even sideways, slowing on the way up, faster on the way down.
    play(
      drop,
      Array.from({ length: 9 }, (_, n) => {
        const t = n / 8;
        return { transform: `translate(${dx * t}px, ${4 * up * t * (1 - t * 0.85)}px) scale(${1 - t * 0.5})`, opacity: t < 0.7 ? 1 : (1 - t) / 0.3 };
      }),
      { duration: 560 + Math.random() * 180, delay: hit },
    );
  }
}

/** The task flies from where it was, stretched along the way, with wind behind it. */
function whoosh(el: HTMLElement, was: DOMRect | null, now: DOMRect) {
  // Not on this view before: it blows in from the side.
  const from = was ? { x: was.left - now.left, y: was.top - now.top } : { x: -Math.min(320, now.width * 0.6), y: 0 };
  const far = Math.hypot(from.x, from.y);
  const lean = Math.max(-10, Math.min(10, from.x / 24));
  const duration = Math.min(720, 420 + far * 0.35);
  const over = { position: "relative", zIndex: 4 };
  el.animate(
    [
      { transform: `translate(${from.x}px, ${from.y}px)`, opacity: was ? 1 : 0, filter: "blur(0)", easing: "cubic-bezier(.6, 0, .5, .6)" },
      { transform: `translate(${from.x * 0.45}px, ${from.y * 0.45}px) skewX(${lean}deg)`, opacity: 0.9, filter: "blur(1.5px)", offset: 0.4, easing: "cubic-bezier(.2, .6, .3, 1)" },
      { transform: `translate(${from.x * -0.025}px, ${from.y * -0.025}px) skewX(${-lean / 4}deg)`, opacity: 1, filter: "blur(0)", offset: 0.82, easing: "ease-in-out" },
      { transform: "none", opacity: 1, filter: "blur(0)" },
    ].map((f) => ({ ...f, ...over })),
    { duration },
  );
  streak(new DOMRect(now.left + from.x, now.top + from.y, now.width, now.height), { x: -from.x, y: -from.y }, duration);
}

/** Speed lines from `r` along `by`. */
function streak(r: DOMRect, by: { x: number; y: number }, duration = 420) {
  const length = Math.hypot(by.x, by.y);
  if (length < 24) return;
  const { x, y } = centre(r);
  const angle = Math.atan2(by.y, by.x);
  const across = Math.abs(Math.cos(angle)) * r.height + Math.abs(Math.sin(angle)) * r.width;
  const lines = 5;
  for (let k = 0; k < lines; k++) {
    const off = (k / (lines - 1) - 0.5) * Math.min(across, 160) * 0.8;
    const line = overlay("fx-wind", { left: x, top: y, width: length, height: k % 2 ? 2 : 3 });
    const at = `rotate(${angle}rad) translateY(${off}px)`;
    play(
      line,
      [
        { transform: `${at} scaleX(0)`, opacity: 0 },
        { transform: `${at} translateX(${length * 0.15}px) scaleX(.6)`, opacity: 0.8, offset: 0.45 },
        { transform: `${at} translateX(${length * 0.95}px) scaleX(.05)`, opacity: 0 },
      ],
      { duration: duration * 0.95, delay: k * 18, easing: "ease-in-out" },
    );
  }
}
