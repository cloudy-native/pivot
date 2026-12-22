/**
 * Text being typed when new data arrives. Most fields show a stored value and
 * save on leaving them, so fresh data would overwrite the half-typed text.
 */
type Field = HTMLInputElement | HTMLTextAreaElement;

let edited: Field | null = null;

const isField = (t: EventTarget | null): t is Field => t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement;

/** Note which field has unsaved text; returns a function that stops. */
export function trackTyping(): () => void {
  const input = (e: Event) => void (edited = isField(e.target) ? e.target : null);
  const out = () => void (edited = null);
  document.addEventListener("input", input, true);
  document.addEventListener("focusout", out);
  return () => {
    document.removeEventListener("input", input, true);
    document.removeEventListener("focusout", out);
  };
}

/** Run `update` (which renders new data) and put back what was being typed. */
export function keepTyping(update: () => void) {
  const el = edited && document.activeElement === edited ? edited : null;
  const was = el && { value: el.value, start: el.selectionStart, end: el.selectionEnd };
  update();
  if (!el || !was || !el.isConnected || el.value === was.value) return;
  el.value = was.value;
  if (was.start !== null) el.setSelectionRange(was.start, was.end);
  // Browsers forget an edit when a script sets the value, and then don't send
  // "change" on leaving. Fields that save on "change" still need it.
  let sent = false;
  el.addEventListener("change", () => void (sent = true), { once: true });
  el.addEventListener("blur", () => sent || el.dispatchEvent(new Event("change", { bubbles: true })), { once: true });
}
