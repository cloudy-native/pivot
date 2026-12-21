import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, onSettled } from "solid-js";
import type { IssueType, Priority, Stage, Status, User } from "../data/types";
import { STAGE_HINT, STAGE_LABEL, STATUS_LABEL } from "../data/types";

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

const TYPE_GLYPH: Record<IssueType, string> = { task: "✓", bug: "●" };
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

export function StagePill(props: { stage: Stage }) {
  return (
    <span class={`stage sg-${props.stage}`} title={STAGE_HINT[props.stage]}>
      {STAGE_LABEL[props.stage]}
    </span>
  );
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

/** "today", "yesterday", "5d ago", "in 3d" for a date or timestamp. */
export function relDay(iso: string, today = new Date().toISOString().slice(0, 10)) {
  const d = Math.round((Date.parse(iso.slice(0, 10)) - Date.parse(today)) / 86_400_000);
  if (d === 0) return "today";
  if (d === -1) return "yesterday";
  if (d === 1) return "tomorrow";
  return d < 0 ? `${-d}d ago` : `in ${d}d`;
}

export function relTime(iso: string) {
  const d = (Date.now() - Date.parse(iso)) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

const ICONS = {
  backlog: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  board: "M4 4h5v16H4zM10.5 4h5v11h-5zM17 4h4v7h-4z",
  spark: "M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7-4.7-1.8 4.7-1.8zM19 15l.8 2.2 2.2.8-2.2.8L19 21l-.8-2.2-2.2-.8 2.2-.8z",
  notes: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5",
  import: "M12 3v12M7 10l5 5 5-5M5 21h14",
  settings: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01",
  more: "M4.5 12h1M11.5 12h1M18.5 12h1",
  close: "M18 6 6 18M6 6l12 12",
  home: "M3 11l9-8 9 8M5 9.5V21h14V9.5M10 21v-6h4v6",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z",
  shelf: "M4 20h16M4 4h4v16H4zM10 8h4v12h-4zM16.5 6.5l3.5-1 3 13.5-3.5 1z",
  plus: "M12 5v14M5 12h14",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  star: "M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z",
  link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
} as const;
export type IconName = keyof typeof ICONS;

/** Stroke icon in currentColor; decorative unless given a label. */
export function Icon(props: { name: IconName; size?: number; label?: string }) {
  const s = () => props.size ?? 16;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={props.label ? undefined : "true"}
      aria-label={props.label}
      role={props.label ? "img" : undefined}
    >
      <path d={ICONS[props.name]} />
    </svg>
  );
}
