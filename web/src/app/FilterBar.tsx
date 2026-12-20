import { createSignal, For, onSettled, Show } from "solid-js";
import { chip, chipLabel, FIELD_LABEL, fieldOptions, parseQuery, valueLabel, type Chip, type Field } from "./filters";
import { chips, db, setChips, visible } from "./store";

let filterInput: HTMLInputElement | undefined;
export const focusFilter = () => filterInput?.focus();

const ADDABLE: Field[] = ["assignee", "status", "type", "priority", "epic", "sprint", "label", "updated", "text"];

/** Editable filter chips + a plain-English box that produces them. */
export function FilterBar() {
  const [text, setText] = createSignal("");
  const [editing, setEditing] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  let addEl!: HTMLSpanElement;
  // The field menu closes on Escape or a click anywhere outside it, not only on mouse-out.
  onSettled(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && setAdding(false);
    const down = (e: MouseEvent) => !addEl.contains(e.target as Node) && setAdding(false);
    window.addEventListener("keydown", key, true);
    window.addEventListener("mousedown", down, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("mousedown", down, true);
    };
  });

  const update = (id: string, fn: (c: Chip) => Chip) => setChips((cs) => cs.map((c) => (c.id === id ? fn(c) : c)));
  const remove = (id: string) => setChips((cs) => cs.filter((c) => c.id !== id));

  const submit = () => {
    const t = text().trim();
    if (!t) return;
    const parsed = parseQuery(t, db);
    setChips((cs) => [...cs, ...parsed]);
    setText("");
  };

  return (
    <div class="filterbar">
      <For each={chips()}>
        {(c) => (
          <span class={{ chip: true, editing: editing() === c.id }}>
            <button class="chiplabel" onClick={() => setEditing(editing() === c.id ? null : c.id)}>
              {chipLabel(c, db)}
            </button>
            <button class="chipx" aria-label="Remove filter" onClick={() => remove(c.id)}>
              ×
            </button>
            <Show when={editing() === c.id}>
              <ChipEditor chip={c} onChange={(fn) => update(c.id, fn)} onClose={() => setEditing(null)} />
            </Show>
          </span>
        )}
      </For>
      <span class="chipadd" ref={addEl}>
        <button class="ghost small" title="Add filter field" onClick={() => setAdding(!adding())}>
          + Filter
        </button>
        <Show when={adding()}>
          <div class="popover" onMouseLeave={() => setAdding(false)}>
            <For each={ADDABLE}>
              {(f) => (
                <button
                  class="ghost"
                  onClick={() => {
                    const c = chip(f, []);
                    setChips((cs) => [...cs, c]);
                    setAdding(false);
                    setEditing(c.id);
                  }}
                >
                  {FIELD_LABEL[f]}
                </button>
              )}
            </For>
          </div>
        </Show>
      </span>
      <input
        ref={(el) => (filterInput = el)}
        class="nlfilter"
        placeholder={chips().length ? "Add more in plain English…" : "Filter in plain English, e.g. “my open bugs”  ( / )"}
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") e.currentTarget.blur();
          if (e.key === "Backspace" && !text() && chips().length) setChips((cs) => cs.slice(0, -1));
        }}
      />
      <Show when={chips().length}>
        <span class="muted small">{visible().length} match</span>
        <button class="ghost small" onClick={() => setChips([])}>
          Clear
        </button>
      </Show>
    </div>
  );
}

function ChipEditor(props: { chip: Chip; onChange: (fn: (c: Chip) => Chip) => void; onClose: () => void }) {
  const opts = () => fieldOptions(props.chip.field, db);
  return (
    <div class="popover chipedit" onKeyDown={(e) => e.key === "Escape" && props.onClose()}>
      <div class="seg">
        <button class={{ on: !props.chip.not }} onClick={() => props.onChange((c) => ({ ...c, not: false }))}>
          {props.chip.field === "text" ? "contains" : "is"}
        </button>
        <button class={{ on: props.chip.not }} onClick={() => props.onChange((c) => ({ ...c, not: true }))}>
          {props.chip.field === "text" ? "excludes" : "is not"}
        </button>
      </div>
      <Show
        when={props.chip.field !== "text"}
        fallback={
          <input
            autofocus
            value={props.chip.values[0] ?? ""}
            placeholder="text"
            onChange={(e) => props.onChange((c) => ({ ...c, values: e.currentTarget.value ? [e.currentTarget.value] : [] }))}
            onKeyDown={(e) => e.key === "Enter" && props.onClose()}
          />
        }
      >
        <For each={opts()}>
          {(v) => (
            <label class="check">
              <input
                type="checkbox"
                checked={props.chip.values.includes(v)}
                onChange={(e) =>
                  props.onChange((c) => ({
                    ...c,
                    values: e.currentTarget.checked ? [...c.values, v] : c.values.filter((x) => x !== v),
                  }))
                }
              />
              {valueLabel(props.chip.field, v, db)}
            </label>
          )}
        </For>
      </Show>
      <button class="small" onClick={props.onClose}>
        Done
      </button>
    </div>
  );
}
