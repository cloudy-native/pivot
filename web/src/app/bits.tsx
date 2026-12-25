import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { inkOn, PROJECT_COLORS, SHORT_RE } from "../data/rules";
import type { Build, Checks, Issue, IssueType, Priority, PrStatus, Project, Stage, Status, User } from "../data/types";
import { clock } from "./clock";
import { arrowKeys, holdFocus } from "./focus";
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

/** A project's two-character badge in its colour. */
export function ProjBadge(props: { project: Pick<Project, "short" | "color" | "name">; size?: "xs" | "sm" | "md" | "lg"; title?: string }) {
  return (
    <span
      class={`projicon ${props.size ?? "sm"}`}
      title={props.title ?? props.project.name}
      style={{ background: props.project.color || "var(--accent)", color: inkOn(props.project.color || "#3b5bdb") }}
    >
      {props.project.short}
    </span>
  );
}

/** Why a badge can't be used, or null. `others` are the other projects' badges. */
export function badgeError(short: string, others: Pick<Project, "short" | "name">[]): string | null {
  if (!SHORT_RE.test(short)) return "Two characters: a letter, then a letter or digit.";
  const clash = others.find((p) => p.short === short);
  return clash ? `${short} is taken by ${clash.name}.` : null;
}

/** Edit a project's two-character badge and its colour. */
export function BadgeEditor(props: {
  short: string;
  color: string;
  name: string;
  error?: string | null;
  onShort: (v: string) => void;
  onColor: (v: string) => void;
}) {
  return (
    <div class="badgeedit">
      <ProjBadge project={{ short: props.short || "?", color: props.color, name: props.name }} size="lg" />
      <label class="field">
        <span>Badge</span>
        <input
          class="shortin"
          maxlength={2}
          value={props.short}
          aria-invalid={props.error ? "true" : undefined}
          onInput={(e) => props.onShort(e.currentTarget.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
        />
      </label>
      <div class="swatches" role="radiogroup" aria-label="Badge colour" onKeyDown={(e) => arrowKeys(e, "[role=radio]")}>
        <For each={PROJECT_COLORS}>
          {(c, n) => (
            <button
              type="button"
              role="radio"
              tabindex={props.color === c || (n() === 0 && !(PROJECT_COLORS as readonly string[]).includes(props.color)) ? "0" : "-1"}
              aria-checked={props.color === c ? "true" : "false"}
              aria-label={c}
              class={{ swatch: true, on: props.color === c }}
              style={{ background: c }}
              onClick={() => props.onColor(c)}
            />
          )}
        </For>
        <label class="swatch custom" title="Any colour">
          <input type="color" value={props.color || "#3b5bdb"} onInput={(e) => props.onColor(e.currentTarget.value)} aria-label="Custom colour" />
        </label>
      </div>
      {props.error ? <p class="err small">{props.error}</p> : null}
    </div>
  );
}

/** What a menu button opens. The first item gets the focus, arrows move, Escape returns to the button. */
export function MenuItems(props: { onClose: () => void; children: JSX.Element }) {
  let el!: HTMLDivElement;
  onSettled(() => el.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true }));
  return (
    <div
      ref={el}
      class="popover"
      role="menu"
      onKeyDown={(e) => {
        arrowKeys(e, "[role=menuitem]");
        if (e.key !== "Escape") return;
        e.stopPropagation();
        // The button is beside the menu.
        el.parentElement?.querySelector<HTMLElement>("[aria-haspopup=menu]")?.focus();
        props.onClose();
      }}
    >
      {props.children}
    </div>
  );
}

/** Small icon button that copies `text` and shows a tick for a moment. */
export function CopyButton(props: { text: string; label?: string }) {
  const [done, setDone] = createSignal(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
    } catch {
      const t = document.createElement("textarea");
      t.value = props.text;
      document.body.append(t);
      t.select();
      document.execCommand("copy");
      t.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <button type="button" class="copybtn" title={done() ? "Copied" : (props.label ?? "Copy")} aria-label={props.label ?? "Copy"} onClick={copy}>
      <Icon name={done() ? "check" : "copy"} size={14} />
    </button>
  );
}

/** Code with a copy button in its corner. */
export function CopyBlock(props: { text: string; label?: string; class?: string }) {
  return (
    <div class="copyblock">
      <pre class={props.class}>{props.text}</pre>
      <CopyButton text={props.text} label={props.label} />
    </div>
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

/** What a task waits for: one by name, the rest counted and in the tooltip. */
export function BlockedMark(props: { by: Issue[]; builds?: Build[] }) {
  const short = () => [...props.by.map((b) => b.key), ...(props.builds ?? []).map((b) => b.name)];
  const long = () => [...props.by.map((b) => `${b.key} ${b.summary}`), ...(props.builds ?? []).map((b) => b.name)];
  return (
    <Show when={short().length}>
      <span class="blockedby" title={`Blocked by ${long().join(", ")}`}>
        Blocked by {short()[0]}
        {short().length > 1 ? ` +${short().length - 1}` : ""}
      </span>
    </Show>
  );
}

const PR_LABEL: Record<PrStatus["state"], string> = { draft: "Draft", open: "Open", merged: "Merged", closed: "Closed" };
const CHECKS_LABEL: Record<Checks, string> = { none: "", running: "checks running", passed: "checks passed", failed: "checks failed" };

/** How a pull request stands on GitHub. */
export function PrPill(props: { pr: PrStatus }) {
  return (
    <>
      <ThreadsNote count={props.pr.threads} />
      <ChecksNote checks={props.pr.checks} />
      <span class={`lozenge pr-${props.pr.state}`}>{PR_LABEL[props.pr.state]}</span>
    </>
  );
}

/** Review comments nobody has resolved yet. */
export function ThreadsNote(props: { count?: number }) {
  return (
    <Show when={props.count}>
      {(n) => (
        <span class="checks small ck-open" title="Unresolved review comments">
          {n()} unresolved
        </span>
      )}
    </Show>
  );
}

export function ChecksNote(props: { checks: Checks }) {
  return (
    <Show when={CHECKS_LABEL[props.checks]}>
      <span class={`checks small ck-${props.checks}`}>{CHECKS_LABEL[props.checks]}</span>
    </Show>
  );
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

/** Close on Escape / backdrop click. Tab stays inside. */
export function Modal(props: { onClose: () => void; children: JSX.Element; class?: string; label: string }) {
  let el!: HTMLDivElement;
  holdFocus(() => el);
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
      <div ref={el} class={`modal ${props.class ?? ""}`} role="dialog" aria-modal="true" tabindex="-1" aria-label={props.label}>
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

/** "5m ago"; moves on by itself where it is shown. */
export function relTime(iso: string) {
  const d = (clock() - Date.parse(iso)) / 1000;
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
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01",
  more: "M4.5 12h1M11.5 12h1M18.5 12h1",
  close: "M18 6 6 18M6 6l12 12",
  home: "M3 11l9-8 9 8M5 9.5V21h14V9.5M10 21v-6h4v6",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z",
  shelf: "M4 20h16M4 4h4v16H4zM10 8h4v12h-4zM16.5 6.5l3.5-1 3 13.5-3.5 1z",
  plus: "M12 5v14M5 12h14",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  star: "M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5",
  lifebuoy: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5.6 5.6l3.6 3.6M14.8 14.8l3.6 3.6M18.4 5.6l-3.6 3.6M9.2 14.8l-3.6 3.6",
  panel: "M4 4h16v16H4zM9 4v16",
  archive: "M3 4h18v4H3zM5 8v12h14V8M10 12h4",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  check: "M5 12l5 5L20 7",
  history: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2",
  refresh: "M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7",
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
