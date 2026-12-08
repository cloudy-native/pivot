import { For, Show } from "solid-js";
import { PERSONAS, type PersonaId } from "../data/personas";
import { me, pending, updateProfile } from "./store";
import { boardGroup, setBoardGroup } from "./views";

/**
 * Your preferences. Priorities, work style and persona are stored on your
 * profile (both backends) and read by the AI when it ranks and assigns work;
 * every AI receipt says which of them it used.
 */
export function Settings() {
  const persona = () => PERSONAS.find((p) => p.id === me()?.persona);
  const save = (field: "priorities" | "workStyle", el: HTMLTextAreaElement) => {
    const v = el.value.trim();
    if (v !== (me()?.[field] ?? "")) updateProfile({ [field]: v });
  };
  let styleEl!: HTMLTextAreaElement;
  
  return (
    <div class="settings">
      <section>
        <h2>How you work</h2>
        <p class="muted">
          The AI reads these when it suggests assignees, ranks “what should I work on?”, and triages notes into
          tickets. Teammates can see them; only you can edit them. Changes save when you leave a field.
        </p>
        <label class="field block">
          <span>Persona</span>
          <select
            value={me()?.persona ?? ""}
            onChange={(e) => updateProfile({ persona: (e.currentTarget.value || null) as PersonaId | null })}
          >
            <option value="">None</option>
            <For each={PERSONAS}>{(p) => <option value={p.id}>{p.name}</option>}</For>
          </select>
        </label>
        <Show when={persona()}>
          {(p) => (
            <p class="muted small">
              {p().blurb}{" "}
              <Show when={!me()?.workStyle}>
                <button
                  class="link"
                  onClick={() => {
                    styleEl.value = p().starter;
                    save("workStyle", styleEl);
                    styleEl.focus();
                  }}
                >
                  Use its starter work style
                </button>
              </Show>
            </p>
          )}
        </Show>
        <label class="field block">
          <span>Priorities</span>
          <textarea
            rows={3}
            maxlength={4000}
            value={me()?.priorities ?? ""}
            placeholder="What matters most right now, e.g. “Guest checkout launch first; no new scope in payments until the cut-over.”"
            onBlur={(e) => save("priorities", e.currentTarget)}
          />
        </label>
        <label class="field block">
          <span>Work style</span>
          <textarea
            ref={styleEl}
            rows={4}
            maxlength={4000}
            value={me()?.workStyle ?? ""}
            placeholder={persona()?.starter ?? "What you like to take on and how, e.g. “Frontend and design work; afternoons for reviews.”"}
            onBlur={(e) => save("workStyle", e.currentTarget)}
          />
        </label>
        <p class="muted small">{pending() ? "Saving…" : "Saved"}</p>
      </section>
      <section>
        <h2>Board</h2>
        <label class="field">
          <span>Group the sprint board by</span>
          <select value={boardGroup()} onChange={(e) => setBoardGroup(e.currentTarget.value as "epic" | "none")}>
            <option value="epic">Epic (swimlanes)</option>
            <option value="none">Nothing</option>
          </select>
        </label>
      </section>
    </div>
  );
}
