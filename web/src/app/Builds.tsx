import { createSignal, For, Show } from "solid-js";
import { isRun } from "../data/rules";
import type { Build, Issue } from "../data/types";
import { addBuild, db, removeBuild, repo } from "./store";

const STATE: Record<Build["state"], string> = {
  waiting: "no run yet",
  running: "running",
  passed: "passed",
  failed: "failed",
  unseen: "can't be seen",
};
const UNSEEN = "Stephen can't see this on GitHub. Check the name, and in Settings that GitHub is connected and has the repository.";

/** The GitHub Actions workflows a task waits for, and a line to add one. */
export function Builds(props: { issue: Issue }) {
  const builds = () => db.details[props.issue.id]?.builds ?? [];
  const [workflow, setWorkflow] = createSignal("");
  const [on, setOn] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const ready = () => !busy() && !!workflow().trim() && (isRun(workflow()) || !!on().trim());
  const add = async () => {
    if (!ready()) return;
    setBusy(true);
    const added = await addBuild(props.issue.id, { workflow: workflow().trim(), ref: on().trim() });
    setBusy(false);
    if (!added) return;
    setWorkflow("");
    setOn("");
  };
  const enter = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    void add();
  };
  return (
    <Show when={repo.github}>
      <section class="links builds">
        <h3>Waits for builds</h3>
        <ul class="plain">
          <For each={builds()} keyed={(b) => b.id}>
            {(b) => (
              <li>
                <a href={b().url} target="_blank" rel="noopener noreferrer" class="ellipsis" title={b().repository}>
                  {b().name}
                </a>
                <span class={`checks small ck-${b().state}`} title={b().state === "unseen" ? UNSEEN : undefined}>
                  {STATE[b().state]}
                  {b().state === "failed" && b().job ? ` at ${b().job}` : ""}
                </span>
                <button class="link muted" aria-label={`Stop waiting for ${b().name}`} title="Stop waiting" onClick={() => removeBuild(props.issue.id, b().id)}>
                  ×
                </button>
              </li>
            )}
          </For>
        </ul>
        <div class="inlineform">
          <input
            placeholder="release.yml"
            title="A workflow file, or the address of one run on GitHub"
            aria-label="Workflow file, or the address of a run"
            value={workflow()}
            onInput={(e) => setWorkflow(e.currentTarget.value)}
            onKeyDown={enter}
          />
          <Show when={!isRun(workflow())}>
            <input
              placeholder="Branch, tag or commit"
              aria-label="Branch, tag or commit it runs on"
              value={on()}
              onInput={(e) => setOn(e.currentTarget.value)}
              onKeyDown={enter}
            />
          </Show>
          <button class="ghost small" disabled={!ready()} onClick={() => void add()}>
            {busy() ? "Asking GitHub…" : "Wait for it"}
          </button>
        </div>
      </section>
    </Show>
  );
}
