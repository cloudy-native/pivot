import { createMemo, createSignal, For, Show } from "solid-js";
import { NO_FILTER } from "../data/filter";
import { comingUp, openMilestones, progress, reachedNote, webUrl, type Progress } from "../data/rules";
import { isOpen, STATUS_LABEL, type Artifact, type IssuePatch, type Milestone, type Project } from "../data/types";
import { Modal, ProjBadge, relDay } from "./bits";
import { projectFilter, setProjectFilter } from "./Filters";
import { db, me, openProject, placeAndClose, projectIssues, projects, setOverlay, today, type Overlay } from "./store";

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

/** What was filed under a milestone, newest first. */
export const milestoneArtifacts = (id: string) =>
  Object.values(db.artifacts)
    .filter((a) => a.milestoneId === id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** Those artifacts, each as its kind and a link when it is on the web. */
export function CameOut(props: { artifacts: Artifact[] }) {
  return (
    <ul class="cameout small">
      <For each={props.artifacts} keyed={(a) => a.id}>
        {(a) => (
          <li>
            <span class="kind">{a().kind}</span>
            <Show when={webUrl(a().location)} fallback={<span title={a().location}>{a().name}</span>}>
              {(url) => (
                <a href={url()} target="_blank" rel="noopener noreferrer">
                  {a().name}
                </a>
              )}
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

/** Where an open task goes when its milestone closes: another milestone's id, or one of these. */
const NONE = "none";
const LATER = "later";
const patchFor = (to: string): IssuePatch => (to === LATER ? { status: "later", milestoneId: null } : { milestoneId: to === NONE ? null : to });

/** Closing a milestone with open tasks: each one says where it goes. */
export function CloseMilestone(props: Omit<Extract<Overlay, { kind: "closeMilestone" }>, "kind">) {
  const m = () => db.milestones[props.milestoneId] as Milestone | undefined;
  const tasks = createMemo(() => projectIssues(m()?.projectId ?? "").filter((i) => i.milestoneId === props.milestoneId));
  const open = createMemo(() => tasks().filter((i) => isOpen(i.status)));
  const others = createMemo(() => openMilestones(Object.values(db.milestones), m()?.projectId ?? "").filter((x) => x.id !== props.milestoneId));
  const usual = () => others()[0]?.id ?? NONE;
  /** Only what was chosen here; the rest go where most would. */
  const [chosen, setChosen] = createSignal<Record<string, string>>({});
  const to = (id: string) => chosen()[id] ?? usual();
  const close = () => setOverlay(null);
  const p = () => progress(tasks(), props.milestoneId);
  const out = () => milestoneArtifacts(props.milestoneId);
  const Places = () => (
    <>
      <For each={others()}>{(x) => <option value={x.id}>Move to {x.name}</option>}</For>
      <option value={NONE}>No milestone</option>
      <option value={LATER}>Later</option>
    </>
  );
  const submit = (e: Event) => {
    e.preventDefault();
    const places = Object.fromEntries(open().map((i) => [i.id, patchFor(to(i.id))]));
    close();
    void placeAndClose(props.milestoneId, props.state, places);
  };
  return (
    <Modal onClose={close} label={props.state === "done" ? "Close milestone" : "Drop milestone"} class="create closems">
      <form onSubmit={submit}>
        <h2>
          {props.state === "done" ? "Close" : "Drop"} {m()?.name}?
        </h2>
        <p class="muted">
          {p().done} of {p().total} done. {open().length === 1 ? "One task is still open. Where does it go?" : `${open().length} tasks are still open. Where do they go?`}
        </p>
        <Show when={open().length > 2}>
          <label class="field inline">
            <span>All of them</span>
            <select
              value={open().every((i) => to(i.id) === to(open()[0].id)) ? to(open()[0].id) : ""}
              onChange={(e) => {
                const v = e.currentTarget.value;
                setChosen(Object.fromEntries(open().map((i) => [i.id, v])));
              }}
            >
              <option value="" disabled>
                Different places
              </option>
              <Places />
            </select>
          </label>
        </Show>
        <ul class="msleft">
          <For each={open()} keyed={(i) => i.id}>
            {(i) => (
              <li>
                <span class="ellipsis" title={i().summary}>
                  <span class="muted small">{i().key}</span> {i().summary}
                </span>
                <span class="muted small">{STATUS_LABEL[i().status]}</span>
                <select class="small" aria-label={`Where ${i().key} goes`} value={to(i().id)} onChange={(e) => setChosen({ ...chosen(), [i().id]: e.currentTarget.value })}>
                  <Places />
                </select>
              </li>
            )}
          </For>
        </ul>
        <Show when={out().length}>
          <h3>What came out of it</h3>
          <CameOut artifacts={out()} />
        </Show>
        <div class="row-fields">
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit">{props.state === "done" ? "Close milestone" : "Drop milestone"}</button>
        </div>
      </form>
    </Modal>
  );
}

/** In a history: a milestone was reached here. */
export function Reached(props: { milestone: Milestone; badge?: boolean }) {
  const m = () => props.milestone;
  const note = () => reachedNote(m(), progress(projectIssues(m().projectId), m().id).done, milestoneArtifacts(m().id).length, me()?.timeZone || "UTC");
  return (
    <p class="reached">
      <Show when={props.badge && db.projects[m().projectId]} fallback={<span class="msdia" aria-hidden="true" />}>
        {(p) => <ProjBadge project={p()} size="xs" />}
      </Show>
      <span>
        <b>{m().name} reached</b> <span class="muted small">{note()}</span>
      </span>
    </p>
  );
}
