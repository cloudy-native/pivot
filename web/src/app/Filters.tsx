import { createMemo, createSignal, For, Show } from "solid-js";
import { choices, isFiltering, matches, NO_FILTER, type Filter } from "../data/filter";
import { liveIssues } from "../data/rules";
import { PRIORITIES, STATUS_LABEL, STATUSES, type Issue } from "../data/types";
import { anyGate, GateKey } from "./Gates";
import { ProjBadge } from "./bits";
import { TaskRow } from "./ProjectView";
import { db, issues, openProject, projects } from "./store";

/** The filter of each project, kept while the app is open, so its list and board agree. */
const [byProject, setByProject] = createSignal<Record<string, Filter>>({});
export const projectFilter = (id: string) => byProject()[id] ?? NO_FILTER;
export const setProjectFilter = (id: string, f: Filter) => setByProject((all) => ({ ...all, [id]: f }));

/** Tasks from every project, starting with what is being worked on. */
const START: Filter = { ...NO_FILTER, status: "doing" };
const [everywhere, setEverywhere] = createSignal<Filter>(START);

/** Status, priority, milestone and label. The board has its statuses as columns, so it leaves that one out. */
export function FilterBar(props: { items: readonly Issue[]; filter: Filter; onChange: (f: Filter) => void; noStatus?: boolean }) {
  const f = () => props.filter;
  const set = (patch: Partial<Filter>) => props.onChange({ ...f(), ...patch });
  const opts = createMemo(() => choices(props.items, f(), db.milestones));
  const on = () => isFiltering(props.noStatus ? { ...f(), status: "" } : f());
  return (
    <div class="filters" role="group" aria-label="Filter tasks">
      <Show when={!props.noStatus}>
        <select class={{ on: !!f().status }} aria-label="Status" value={f().status} onChange={(e) => set({ status: e.currentTarget.value as Filter["status"] })}>
          <option value="">Any status</option>
          <option value="open">Open</option>
          <For each={STATUSES}>{(s) => <option value={s}>{STATUS_LABEL[s]}</option>}</For>
        </select>
      </Show>
      <select class={{ on: !!f().priority }} aria-label="Priority" value={f().priority} onChange={(e) => set({ priority: e.currentTarget.value as Filter["priority"] })}>
        <option value="">Any priority</option>
        <For each={PRIORITIES}>{(p) => <option value={p}>{p[0].toUpperCase() + p.slice(1)}</option>}</For>
      </select>
      <Show when={opts().milestones.length}>
        <select class={{ on: !!f().milestone }} aria-label="Milestone" value={f().milestone} onChange={(e) => set({ milestone: e.currentTarget.value })}>
          <option value="">Any milestone</option>
          <For each={opts().milestones}>{(m) => <option value={m}>{m}</option>}</For>
        </select>
      </Show>
      <Show when={opts().labels.length}>
        <select class={{ on: !!f().label }} aria-label="Label" value={f().label} onChange={(e) => set({ label: e.currentTarget.value })}>
          <option value="">Any label</option>
          <For each={opts().labels}>{(l) => <option value={l}>{l}</option>}</For>
        </select>
      </Show>
      <Show when={on()}>
        <button class="link small" onClick={() => props.onChange(NO_FILTER)}>
          Clear
        </button>
      </Show>
    </div>
  );
}

/** Tasks across all projects not on the shelf, by project. */
export function AllTasks() {
  const all = createMemo(() => liveIssues(issues(), projects()));
  const shown = createMemo(() => {
    const f = everywhere();
    const hit = all().filter((i) => matches(i, f, db.milestones));
    // Closed work has no order of its own: latest first.
    return f.status === "done" || f.status === "dropped" ? hit.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : hit;
  });
  const groups = createMemo(() =>
    projects()
      .map((p) => ({ id: p.id, items: shown().filter((i) => i.projectId === p.id) }))
      .filter((g) => g.items.length),
  );
  return (
    <div class="work">
      <div class="workbar">
        <FilterBar items={all()} filter={everywhere()} onChange={setEverywhere} />
        <span class="spacer" />
        <span class="muted small">
          {shown().length} {shown().length === 1 ? "task" : "tasks"}
        </span>
      </div>
      <For each={groups()} keyed={(g) => g.id}>
        {(g) => (
          <section class="trackgroup">
            <header>
              <Show when={db.projects[g().id]}>
                {(p) => (
                  <button class="link projlink" onClick={() => openProject(p().id, "work")}>
                    <ProjBadge project={p()} size="xs" title="" /> <b>{p().name}</b>
                  </button>
                )}
              </Show>
              <span class="muted small">{g().items.length}</span>
            </header>
            <ul class="rows">
              <For each={g().items}>{(i) => <TaskRow issue={i} />}</For>
            </ul>
          </section>
        )}
      </For>
      <Show when={anyGate(shown())}>
        <GateKey />
      </Show>
      <Show when={!groups().length}>
        <p class="muted">No task matches.</p>
      </Show>
    </div>
  );
}
