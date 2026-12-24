/**
 * Pull to refresh for an app opened from the home screen, which has no reload
 * button. In a browser tab the browser's own button and gesture do this.
 */

/** Finger travel that counts as a pull. The disc follows at half the speed. */
export const PULL_AT = 120;
const MAX = 180;
/** A finger held this long before it moves is picking up a task or selecting text. */
const HOLD_MS = 400;

export interface PullDeps {
  /** The pane a touch on `target` could pull, if it is at its top. */
  pane(target: EventTarget | null): HTMLElement | null;
  /** Something else has the person's hands: typing, a dialog, a selection. */
  busy(): boolean;
  /** How far the pull is, or null when it is over. */
  onPull(at: { px: number; pane: HTMLElement } | null): void;
  onRefresh(): void;
}

/** Opened from the home screen or as an installed app? */
export const isStandalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

/** The outermost scroll area around `target` inside `within`, unless it or anything in it is scrolled down. */
export function paneAtTop(target: EventTarget | null, within: string): HTMLElement | null {
  const el = target instanceof Element ? target : null;
  const last = el?.closest(within);
  let pane: HTMLElement | null = null;
  for (let at = last ? el : null; at; at = at === last ? null : at.parentElement) {
    if (at.scrollTop > 0) return null;
    if (at instanceof HTMLElement && /auto|scroll/.test(getComputedStyle(at).overflowY)) pane = at;
  }
  return pane;
}

/** Follow touches on `root`. Returns a function that stops. */
export function followPull(root: HTMLElement, deps: PullDeps): () => void {
  let from: { x: number; y: number; at: number; pane: HTMLElement } | null = null;
  let px: number | null = null;

  const end = () => {
    from = null;
    if (px !== null) deps.onPull(null);
    px = null;
  };
  const start = (e: TouchEvent) => {
    // A second finger ends it.
    end();
    if (e.touches.length !== 1) return;
    const pane = deps.pane(e.target);
    const t = e.touches[0];
    if (pane) from = { x: t.clientX, y: t.clientY, at: e.timeStamp, pane };
  };
  const move = (e: TouchEvent) => {
    if (!from) return;
    const dx = e.touches[0].clientX - from.x;
    const dy = e.touches[0].clientY - from.y;
    if (px === null) {
      if (!dx && !dy) return;
      // The first move decides, because iOS won't give up a scroll it has started.
      const pull = dy > Math.abs(dx) && e.cancelable && from.pane.scrollTop <= 0 && e.timeStamp - from.at < HOLD_MS && !deps.busy();
      if (!pull) return void (from = null);
    }
    e.preventDefault();
    px = Math.min(MAX, Math.max(0, dy));
    deps.onPull({ px, pane: from.pane });
  };
  const lift = () => {
    const far = px !== null && px >= PULL_AT;
    end();
    if (far) deps.onRefresh();
  };

  root.addEventListener("touchstart", start, { passive: true });
  // Not passive, and there from the start: iOS ignores one added during the touch.
  root.addEventListener("touchmove", move, { passive: false });
  root.addEventListener("touchend", lift);
  root.addEventListener("touchcancel", end);
  return () => {
    root.removeEventListener("touchstart", start);
    root.removeEventListener("touchmove", move);
    root.removeEventListener("touchend", lift);
    root.removeEventListener("touchcancel", end);
  };
}
