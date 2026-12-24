import { onSettled } from "solid-js";

/** Open dialogs, the newest last: only that one keeps the focus. */
const open: HTMLElement[] = [];
/** Where the focus was before the first dialog opened. */
let from: { el: HTMLElement; row?: string } | null = null;

const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex]";

const reachable = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0,
  );

function onTab(e: KeyboardEvent) {
  const dialog = open.at(-1);
  if (e.key !== "Tab" || !dialog || e.ctrlKey || e.metaKey || e.altKey) return;
  // Every step is ours, not just the wrap at the ends: Safari's own Tab skips buttons, so it would leave early.
  e.preventDefault();
  const all = reachable(dialog);
  if (!all.length) return dialog.focus();
  const at = all.indexOf(document.activeElement as HTMLElement);
  const next = at < 0 ? (e.shiftKey ? all.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + all.length) % all.length;
  all[next].focus();
  if (all[next] instanceof HTMLInputElement) (all[next] as HTMLInputElement).select();
}

/** Put the focus on a task's row or card, without scrolling. */
export function focusRow(row: HTMLElement) {
  (row.matches("button, [tabindex]") ? row : row.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
}

/** The row or card of a task or project ("p:<id>"), if it is on screen. */
export function focusNav(id: string) {
  const row = document.querySelector<HTMLElement>(`main [data-nav="${CSS.escape(id)}"]`);
  if (row) focusRow(row);
}

/** Arrow keys, Home and End move the focus among `selector` in the element that handles the key. */
export function arrowKeys(e: KeyboardEvent & { currentTarget: HTMLElement }, selector: string) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  all[(to + all.length) % all.length].focus();
}

function giveBack() {
  // One dialog can open the next (the command bar opens "New task"): wait for the last to close.
  if (open.length) return;
  const was = from;
  from = null;
  // Whatever closed the dialog may have put the focus somewhere on purpose.
  if (!was || (document.activeElement && document.activeElement !== document.body)) return;
  if (was.el.isConnected) return was.el.focus({ preventScroll: true });
  // The row was drawn again meanwhile.
  if (was.row) focusNav(was.row);
}

/**
 * Keep Tab inside a dialog while it is open, and return the focus on closing.
 * Call it in the dialog's component, which must render `dialog()` with tabindex="-1".
 */
export function holdFocus(dialog: () => HTMLElement) {
  const active = document.activeElement;
  if (!from && !open.length && active instanceof HTMLElement && active !== document.body)
    from = { el: active, row: active.closest<HTMLElement>("[data-nav]")?.dataset.nav };
  onSettled(() => {
    const el = dialog();
    if (!open.length) document.addEventListener("keydown", onTab, true);
    open.push(el);
    // After the dialog's own choice of first field.
    setTimeout(() => open.at(-1) === el && !el.contains(document.activeElement) && el.focus());
    return () => {
      open.splice(open.indexOf(el), 1);
      if (!open.length) document.removeEventListener("keydown", onTab, true);
      setTimeout(giveBack);
    };
  });
}
