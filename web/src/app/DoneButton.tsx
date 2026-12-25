import { Show } from "solid-js";
import { readyForDone } from "../data/rules";
import type { Issue } from "../data/types";
import { markDone } from "./store";

/** One click to Done, once no check lacks evidence. Nothing until then. `main`: the next thing to do here. */
export function DoneButton(props: { issue: Issue; main?: boolean }) {
  return (
    <Show when={readyForDone(props.issue)}>
      <button
        class={{ todone: true, ghost: !props.main, small: !props.main }}
        title={props.issue.doneWhen.length ? "Every check has evidence: mark it Done" : "It has no checks: mark it Done"}
        aria-label={`Mark ${props.issue.key} Done`}
        // The row or card under it opens the task.
        onClick={(e) => (e.stopPropagation(), markDone(props.issue))}
      >
        → Done
      </button>
    </Show>
  );
}
