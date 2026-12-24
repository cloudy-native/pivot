import { createMemo, createSignal, For, Show } from "solid-js";
import { NO_FILTER } from "../data/filter";
import { comingUp, openMilestones, progress, type Progress } from "../data/rules";
import type { Milestone, Project } from "../data/types";
import { ProjBadge, relDay } from "./bits";
import { projectFilter, setProjectFilter } from "./Filters";
import { db, openProject, projectIssues, projects, today } from "./store";

/** "13 Jan", or "13 Jan 2028" when it isn't this year or the next few months. */
export function shortDate(day: string, now = today()): string {
  const far = Math.abs(Date.parse(day) - Date.parse(now)) > 300 * 86_400_000;
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", ...(far && { year: "numeric" }), timeZone: "UTC" });
}

export const lateDay = (m: Milestone) => m.state === "open" && !!m.due && m.due < today();

/** Done, in progress, waiting for you and the rest, as one bar. */
export function ProgressBar(props: { of: Progress }) {
  const p = () => props.of;
  const parts = () => [["done", p().done], ["active", p().active], ["waiting", p().waiting], ["rest", p().rest]] as const;
  const says = () => `${p().done} of ${p().total} done, ${p().active} in progress, ${p().waiting} waiting for you`;
  return (
    <span class="msbar" role="img" aria-label={says()} title={says()}>
      <For each={parts()}>{([kind, n]) => <Show when={n}>{(n) => <i class={kind} style={{ "flex-grow": n() }} />}</Show>}</For>
    </span>
  );
}

/** A task's milestone, with its date: the date is what gets lost otherwise. */
export function MilestoneChip(props: { milestone: Milestone }) {
  const m = () => props.milestone;
  return (
    <span class={{ mstone: true, late: lateDay(m()) }} title={`Milestone ${m().name}${m().due ? `, ${relDay(m().due!, today())}` : ""}`}>
      <span class="msnm">{m().name}</span>
      <Show when={m().state === "open" && m().due}>{(d) => <> · {shortDate(d())}</>}</Show>
    </span>
  );
}

/** A milestone as the heading of its tasks. */
export function MilestoneHead(props: { milestone: Milestone }) {
  const m = () => props.milestone;
  const p = createMemo(() => progress(projectIssues(m().projectId), m().id));
  return (
    <>
      <span class={{ msdia: true, late: lateDay(m()) }} aria-hidden="true" />
      <b title={m().description || undefined}>{m().name}</b>
      <Show when={m().due}>
        {(d) => (
          <span class={{ small: true, muted: !lateDay(m()), latetext: lateDay(m()) }}>
            {shortDate(d())}, {relDay(d(), today())}
          </span>
        )}
      </Show>
      <span class="muted small">
        {p().done} of {p().total} done
      </span>
    </>
  );
}

/** The milestone a project is heading for, above its tasks. Press it to see only its tasks. */
export function MilestoneStrip(props: { project: Project }) {
  const open = createMemo(() => openMilestones(Object.values(db.milestones), props.project.id));
  const filter = () => projectFilter(props.project.id);
  const on = (m: Milestone) => filter().milestone === m.name;
  const toggle = (m: Milestone) => setProjectFilter(props.project.id, { ...filter(), milestone: on(m) ? "" : m.name });
  return (
    <Show when={open()[0]}>
      {(m) => {
        const p = createMemo(() => progress(projectIssues(props.project.id), m().id));
        return (
          <div class="msstrip">
            <button class={{ msnow: true, on: on(m()) }} aria-pressed={on(m()) ? "true" : "false"} title={on(m()) ? "Show every task" : "Show only its tasks"} onClick={() => toggle(m())}>
              <MilestoneHead milestone={m()} />
              <Show when={p().total}>
                <ProgressBar of={p()} />
              </Show>
              <Show when={p().waiting}>
                {(n) => (
                  <span class="where">
                    {n()} {n() === 1 ? "needs" : "need"} you
                  </span>
                )}
              </Show>
            </button>
            <Show when={open()[1]}>
              {(next) => (
                <button class={{ link: true, small: true, on: on(next()) }} aria-pressed={on(next()) ? "true" : "false"} title={on(next()) ? "Show every task" : "Show only its tasks"} onClick={() => toggle(next())}>
                  then {next().name}
                </button>
              )}
            </Show>
          </div>
        );
      }}
    </Show>
  );
}

/** Under a task's milestone: when it is due, how far it is, and the way to the rest of it. */
export function MilestoneNote(props: { milestone: Milestone }) {
  const m = () => props.milestone;
  const p = createMemo(() => progress(projectIssues(m().projectId), m().id));
  return (
    <div class="msnote small">
      <Show when={m().due}>
        {(d) => (
          <span class={{ muted: !lateDay(m()), latetext: lateDay(m()) }}>
            {relDay(d(), today())}
          </span>
        )}
      </Show>
      <span class="muted">
        {p().done} of {p().total} done
      </span>
      <button class="link small" onClick={() => showTasks(m())}>
        Show its tasks
      </button>
    </div>
  );
}

/** Its tasks, in the project's list. */
export function showTasks(m: Milestone) {
  setProjectFilter(m.projectId, { ...NO_FILTER, milestone: m.name });
  openProject(m.projectId, "work");
}

/** The place where its date is changed. */
export function editDate(m: Milestone) {
  openProject(m.projectId, "about");
  requestAnimationFrame(() => {
    const el = document.getElementById(`date-${m.id}`);
    el?.scrollIntoView({ block: "center" });
    el?.focus();
  });
}

/** On a project's card: the milestone it is heading for. */
export function CardMilestone(props: { milestone: Milestone }) {
  const m = () => props.milestone;
  const p = createMemo(() => progress(projectIssues(m().projectId), m().id));
  return (
    <div class="cardms small">
      <span class="ellipsis">{m().name}</span>
      <Show when={m().due}>{(d) => <span class={{ muted: !lateDay(m()), latetext: lateDay(m()) }}>{relDay(d(), today())}</span>}</Show>
      <Show when={p().total}>
        <ProgressBar of={p()} />
      </Show>
    </div>
  );
}

const SHOWN = 6;

/** Home: the milestones that come up, across projects. Nothing when there are none. */
export function ComingUp() {
  const [all, setAll] = createSignal(false);
  const list = createMemo(() => comingUp({ projects: projects(), milestones: Object.values(db.milestones) }, today()));
  return (
    <Show when={list().length}>
      <section class="box">
        <header>
          <h2>Coming up</h2>
        </header>
        <ul class="upcoming">
          <For each={all() ? list() : list().slice(0, SHOWN)} keyed={(m) => m.id}>
            {(m) => {
              const p = createMemo(() => progress(projectIssues(m().projectId), m().id));
              return (
                <li>
                  <button title="See its tasks" onClick={() => showTasks(m())}>
                    <ProjBadge project={db.projects[m().projectId]} size="sm" title="" />
                    <b class="ellipsis">{m().name}</b>
                    <span class={{ small: true, muted: !lateDay(m()), latetext: lateDay(m()) }}>
                      <Show when={m().due} fallback="no date">
                        {(d) => (
                          <>
                            {shortDate(d())}, {relDay(d(), today())}
                          </>
                        )}
                      </Show>
                    </span>
                    <span class="muted small ellipsis upsub">
                      {db.projects[m().projectId]?.name} · {p().total ? `${p().done} of ${p().total} done` : "no tasks yet"}
                    </span>
                    <Show when={p().total}>
                      <ProgressBar of={p()} />
                    </Show>
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
        <Show when={list().length > SHOWN}>
          <button class="link small" onClick={() => setAll(!all())}>
            {all() ? "Show fewer" : `Show ${list().length - SHOWN} more`}
          </button>
        </Show>
      </section>
    </Show>
  );
}
