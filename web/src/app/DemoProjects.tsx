import { createEffect, createSignal, Show } from "solid-js";
import { addDemo, issues, projects, removeDemo } from "./store";

const KEY = "pivot.demo";

/**
 * On Home while there are no projects: look around with demo projects, or
 * start empty. The answer holds until the workspace is empty again.
 */
export function DemoOffer() {
  const [declined, setDeclined] = createSignal(localStorage.getItem(KEY) === "no");
  const [adding, setAdding] = createSignal(false);
  createEffect(
    () => projects().length > 0,
    (any) => {
      if (!any) return;
      localStorage.removeItem(KEY);
      setDeclined(false);
    },
  );
  const decline = () => {
    localStorage.setItem(KEY, "no");
    setDeclined(true);
  };
  const add = async () => {
    setAdding(true);
    await addDemo();
    setAdding(false);
  };
  return (
    <Show when={!projects().length && !declined()}>
      <section class="box">
        <h2>Look around with demo projects?</h2>
        <p class="muted">Seven made-up projects, one at every stage. You can remove them in one step.</p>
        <div class="row-fields">
          <button class="primary" disabled={adding()} onClick={add}>
            Add demo projects
          </button>
          <button class="ghost" disabled={adding()} onClick={decline}>
            Start empty
          </button>
        </div>
      </section>
    </Show>
  );
}

/** Ask, then delete every demo project. */
export function confirmRemoveDemo() {
  const demo = projects().filter((p) => p.demo);
  const ids = new Set(demo.map((p) => p.id));
  const tasks = issues().filter((i) => ids.has(i.projectId)).length;
  if (
    confirm(
      `Remove ${demo.map((p) => p.name).join(", ")}, with all ${tasks} tasks in them, including any you added? Your other projects stay. This can't be undone.`,
    )
  )
    return removeDemo();
}

/** Under Home's project list while demo projects are around. */
export function DemoNote() {
  const n = () => projects().filter((p) => p.demo).length;
  return (
    <Show when={n()}>
      <p class="muted small">
        {n()} demo project{n() === 1 ? "" : "s"} here.{" "}
        <button class="link" onClick={confirmRemoveDemo}>
          Remove {n() === 1 ? "it" : "them"}
        </button>
      </p>
    </Show>
  );
}
