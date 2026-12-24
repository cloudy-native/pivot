import { createSignal, flush, For, Show } from "solid-js";
import type { Issue } from "../data/types";
import { Markdown } from "./Markdown";
import { answerStep } from "./store";

/** What an agent needs from you, and one click to answer it. */
export function Step(props: { issue: Issue }) {
  const [writing, setWriting] = createSignal(false);
  // Rows cached before steps existed have neither field.
  let replyBtn: HTMLButtonElement | undefined;
  const step = () => props.issue.needsStep ?? "";
  const choices = () => props.issue.needsChoices ?? [];
  const reply = (text: string) => text.trim() && answerStep(props.issue.id, text.trim());
  return (
    <div class="step">
      <Show when={step()}>
        <Markdown text={step()} />
      </Show>
      <div class="answers">
        <Show when={choices().length} fallback={<button class="ghost" onClick={() => reply("Done")}>Done my part</button>}>
          <For each={choices()}>{(c) => <button class="ghost" onClick={() => reply(c)}>{c}</button>}</For>
        </Show>
        <Show
          when={writing()}
          fallback={
            <button ref={(el) => (replyBtn = el)} class="link" onClick={() => setWriting(true)}>
              Reply…
            </button>
          }
        >
          <input
            ref={(el) => setTimeout(() => el.focus())}
            aria-label={`Reply to ${props.issue.key}`}
            placeholder="Your answer, then ⏎"
            onKeyDown={(e) => {
              if (e.key === "Enter") reply(e.currentTarget.value);
              if (e.key === "Escape") (e.stopPropagation(), setWriting(false), flush(), replyBtn?.focus());
            }}
          />
        </Show>
      </div>
    </div>
  );
}
