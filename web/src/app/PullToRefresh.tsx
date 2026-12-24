import { createSignal, onSettled, Show } from "solid-js";
import { Icon } from "./bits";
import { occupied } from "./motion";
import { followPull, isStandalone, paneAtTop, PULL_AT } from "./pull";
import { refreshingNow, refreshNow } from "./store";

/** The pull gesture, and the disc that shows it. The disc also shows a Refresh from the menu. */
export function PullToRefresh() {
  const [pull, setPull] = createSignal<{ px: number; x: number; y: number } | null>(null);
  /** Where the pull let go: the disc waits there. */
  let left: { px: number; x: number; y: number } | null = null;
  onSettled(() => {
    if (!isStandalone()) return;
    return followPull(document.getElementById("root")!, {
      pane: (t) => paneAtTop(t, "main, .panel"),
      busy: () => refreshingNow() || occupied() || !!String(getSelection() ?? ""),
      onPull(at) {
        if (!at) return void setPull(null);
        const r = at.pane.getBoundingClientRect();
        // Below the notch, when the pane runs under it.
        left = { px: PULL_AT, x: r.left + r.width / 2, y: Math.max(r.top, document.querySelector(".top")?.getBoundingClientRect().bottom ?? 0) };
        setPull({ ...left, px: at.px });
      },
      onRefresh: () => void refreshNow().finally(() => (left = null)),
    });
  });
  /** From the menu: under the top bar. */
  const rest = () => {
    const r = document.querySelector(".top")?.getBoundingClientRect();
    return { px: PULL_AT, x: r ? r.left + r.width / 2 : innerWidth / 2, y: r?.bottom ?? 0 };
  };
  const at = () => pull() ?? (refreshingNow() ? (left ?? rest()) : null);
  return (
    <Show when={at()}>
      {(p) => (
        <div
          class={{ pull: true, ready: p().px >= PULL_AT, busy: refreshingNow() }}
          role="status"
          aria-label={refreshingNow() ? "Refreshing" : undefined}
          style={{ left: `${p().x}px`, top: `${p().y + p().px / 2 - 48}px`, opacity: Math.min(1, p().px / 60) }}
        >
          <span style={{ display: "grid", transform: `rotate(${p().px * 2}deg)` }}>
            <Icon name="refresh" size={20} />
          </span>
        </div>
      )}
    </Show>
  );
}
