import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, onSettled } from "solid-js";
import type { IssueType, Priority, Status, User } from "../data/types";
import { STATUS_LABEL } from "../data/types";

export function Avatar(props: { user?: User; size?: number }) {
  const s = () => props.size ?? 22;
  return (
    <span
      class="avatar"
      title={props.user?.name ?? "Unassigned"}
      style={{
        width: `${s()}px`,
        height: `${s()}px`,
        "font-size": `${s() * 0.42}px`,
        background: props.user?.color ?? "transparent",
        border: props.user ? "0" : "1px dashed var(--muted)",
      }}
    >
      {props.user?.initials ?? ""}
    </span>
  );
}

const TYPE_GLYPH: Record<IssueType, string> = { epic: "⚡", story: "■", task: "✓", bug: "●" };
export function TypeIcon(props: { type: IssueType }) {
  return (
    <span class={`type type-${props.type}`} title={props.type}>
      {TYPE_GLYPH[props.type]}
    </span>
  );
}

const PRI_GLYPH: Record<Priority, string> = { highest: "⇈", high: "↑", medium: "=", low: "↓", lowest: "⇊" };
export function PriorityIcon(props: { priority: Priority }) {
  return (
    <span class={`pri pri-${props.priority}`} title={`Priority: ${props.priority}`}>
      {PRI_GLYPH[props.priority]}
    </span>
  );
}

export function StatusPill(props: { status: Status }) {
  return <span class={`lozenge st-${props.status}`}>{STATUS_LABEL[props.status]}</span>;
}

export function Kbd(props: { children: JSX.Element }) {
  return <kbd>{props.children}</kbd>;
}

export const isMac = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

/**
 * Fixed-row-height virtual list. Renders only rows in view (+ overscan) and
 * reuses DOM nodes by key, so 10 or 10,000 rows cost the same to scroll.
 */
export function VirtualList<T>(props: {
  items: T[];
  rowHeight: number;
  key: (item: T) => string;
  children: (item: () => T, index: () => number) => JSX.Element;
  ref?: (api: { scrollToIndex: (i: number) => void }) => void;
  class?: string;
}) {
  let el!: HTMLDivElement;
  const [top, setTop] = createSignal(0);
  const [height, setHeight] = createSignal(800);
  const overscan = 8;

  onSettled(() => {
    setHeight(el.clientHeight);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  });

  props.ref?.({
    scrollToIndex(i) {
      const y = i * props.rowHeight;
      if (y < el.scrollTop) el.scrollTop = y;
      else if (y + props.rowHeight > el.scrollTop + el.clientHeight)
        el.scrollTop = y + props.rowHeight - el.clientHeight;
    },
  });

  const range = createMemo(() => {
    const start = Math.max(0, Math.floor(top() / props.rowHeight) - overscan);
    const end = Math.min(props.items.length, Math.ceil((top() + height()) / props.rowHeight) + overscan);
    return { start, end };
  });
  const slice = createMemo(() => {
    const { start, end } = range();
    return props.items.slice(start, end).map((item, k) => ({ item, index: start + k }));
  });

  return (
    <div class={`vlist ${props.class ?? ""}`} ref={el} onScroll={() => setTop(el.scrollTop)}>
      <div style={{ height: `${props.items.length * props.rowHeight}px`, position: "relative" }}>
        <For each={slice()} keyed={(r) => props.key(r.item)}>
          {(r) => (
            <div
              class="vrow"
              style={{ transform: `translateY(${r().index * props.rowHeight}px)`, height: `${props.rowHeight}px` }}
            >
              {props.children(
                () => r().item,
                () => r().index,
              )}
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

/** Close on Escape / backdrop click. */
export function Modal(props: { onClose: () => void; children: JSX.Element; class?: string; label: string }) {
  return (
    <div
      class="backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          props.onClose();
        }
      }}
    >
      <div class={`modal ${props.class ?? ""}`} role="dialog" aria-label={props.label}>
        {props.children}
      </div>
    </div>
  );
}

export function relTime(iso: string) {
  const d = (Date.now() - Date.parse(iso)) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}
