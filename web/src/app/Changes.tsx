import { createEffect, createMemo, createSignal, flush, For, Show } from "solid-js";
import { by, byDay, diffs, said } from "../data/changes";
import { retrying } from "../data/retry";
import { todayIn } from "../data/rules";
import type { Change, ChangePage, ChangeQuery, Project } from "../data/types";
import { Avatar, Icon, ProjBadge, relDay } from "./bits";
import { Markdown } from "./Markdown";
import { Reached } from "./Milestones";
import { animateHistory, NOTHING } from "./motion";
import { db, me, openIssue, openProject, repo, savedAt, today } from "./store";

const PAGE = 50;
/** The most one request returns. */
const MAX_PAGE = 200;

/**
 * Read a history, page by page; reads it again when something is saved, here or elsewhere. What came from elsewhere is
 * pointed out inside `root`, and scrolled to if `follow`.
 */
function useChanges(query: () => ChangeQuery, root: () => HTMLElement | undefined, follow: boolean) {
  const [page, setPage] = createSignal<ChangePage | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  let turn = 0;
  let shownFor = "";
  /** What page() holds, for reading outside of rendering. */
  let held: ChangePage | null = null;
  const show = (p: ChangePage | null) => void setPage((held = p));
  const read = async (q: ChangeQuery, more: boolean, limit: number, again: "" | "mine" | "live" = "") => {
    const mine = ++turn;
    const old = held;
    setBusy(true);
    try {
      const ask = () => repo.history!.list({ ...q, limit, before: more ? (old?.next ?? undefined) : undefined });
      const p = await (again ? retrying(ask, () => mine === turn) : ask());
      // A newer question was asked meanwhile.
      if (mine !== turn) return;
      const el = root();
      if (again && old && el) {
        const had = new Set(old.changes.map((c) => c.id));
        const oldest = old.changes.at(-1)?.at ?? "";
        const added = p.changes.filter((c) => !had.has(c.id) && c.at >= oldest).map((c) => c.id);
        animateHistory(el, again === "live" ? { added, changed: [] } : NOTHING, () => (show(p), flush()), follow);
      } else show(more && old ? { ...p, changes: [...old.changes, ...p.changes] } : p);
      setError("");
    } catch (e) {
      if (mine === turn) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === turn) setBusy(false);
    }
  };
  createEffect(
    () => [JSON.stringify(query()), savedAt()] as const,
    ([q, saved]) => {
      if (!repo.history) return;
      // The same question again keeps as many entries as were on screen.
      const again = q === shownFor && !!held;
      const had = again ? held!.changes.length : 0;
      if (q !== shownFor) show(null);
      shownFor = q;
      void read(JSON.parse(q), false, Math.min(MAX_PAGE, Math.max(PAGE, had)), !again ? "" : saved.live ? "live" : "mine");
    },
  );
  return { page, error, busy, more: () => read(query(), true, PAGE) };
}

const SINCE: [string, string][] = [
  ["", "Any time"],
  ["today", "Today"],
  ["yesterday", "Since yesterday"],
  ["monday", "Since Monday"],
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
];

export const Offline = () => (
  <p class="muted small">History needs the online version: the offline demo doesn't record who changed what.</p>
);

/** What changed in a project and who did it: its History tab. River.tsx tells all projects by session. */
export function Changes(props: { project: Project }) {
  const [since, setSince] = createSignal("");
  let root!: HTMLDivElement;
  const h = useChanges(() => ({ project: props.project.id, since: since() || undefined }), () => root, true);
  const zone = () => me()?.timeZone || "UTC";
  const reached = createMemo(() => Object.values(db.milestones).filter((m) => m.projectId === props.project.id && m.state === "done" && m.closedAt));
  const days = createMemo(() => byDay(h.page()?.changes ?? [], zone()));
  return (
    <div class="changes" ref={root}>
      <Show when={repo.history} fallback={<Offline />}>
        <div class="workbar">
          <select class="small" aria-label="Since" value={since()} onChange={(e) => setSince(e.currentTarget.value)}>
            <For each={SINCE}>{([v, label]) => <option value={v}>{label}</option>}</For>
          </select>
          <span class="muted small">
            Your agents can answer this too: “what changed on {props.project.name} since Monday?”
          </span>
        </div>
        <Show when={h.error()}>{(e) => <p class="err small">Couldn't load the history: {e()}</p>}</Show>
        <Show when={h.page()} fallback={<Show when={!h.error()}><p class="muted small">Loading…</p></Show>}>
          <Show when={days().length} fallback={<p class="muted small">Nothing changed{since() ? " in that time" : " yet"}.</p>}>
            <For each={days()} keyed={(d) => d.day}>
              {(d) => (
                <section>
                  <h3>
                    {new Date(`${d().day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })}{" "}
                    <span class="muted small">{relDay(d().day, today())}</span>
                  </h3>
                  <For each={reached().filter((m) => todayIn(zone(), new Date(m.closedAt!)) === d().day)} keyed={(m) => m.id}>
                    {(m) => <Reached milestone={m()} />}
                  </For>
                  <Entries changes={d().changes} zone={zone()} project={props.project.id} />
                </section>
              )}
            </For>
          </Show>
          <More h={h} />
          <Show when={!h.page()?.next && !since() && h.page()?.recordedFrom}>
            {(from) => <p class="muted small">Stephen started keeping history on {from().slice(0, 10)}. Changes before that weren't recorded.</p>}
          </Show>
        </Show>
      </Show>
    </div>
  );
}

function More(props: { h: ReturnType<typeof useChanges> }) {
  return (
    <Show when={props.h.page()?.next}>
      <button class="ghost" disabled={props.h.busy()} onClick={() => props.h.more()}>
        {props.h.busy() ? "Loading…" : "Show older"}
      </button>
    </Show>
  );
}

/** A task's history, folded at the end of its panel; read when it is opened. */
export function TaskHistory(props: { id: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={repo.history}>
      <details class="taskhistory" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>History</summary>
        <Show when={open()}>
          <TaskEntries id={props.id} />
        </Show>
      </details>
    </Show>
  );
}

function TaskEntries(props: { id: string }) {
  let root!: HTMLDivElement;
  // It sits below the task: scrolling the panel here would take the task away.
  const h = useChanges(() => ({ issue: props.id }), () => root, false);
  return (
    <div ref={root}>
      <Show when={h.error()}>{(e) => <p class="err small">Couldn't load the history: {e()}</p>}</Show>
      <Show when={h.page()} fallback={<Show when={!h.error()}><p class="muted small">Loading…</p></Show>}>
        <Show when={h.page()!.changes.length} fallback={<p class="muted small">Nothing recorded for this task yet.</p>}>
          <Entries changes={h.page()!.changes} zone={me()?.timeZone || "UTC"} issue={props.id} />
        </Show>
        <More h={h} />
      </Show>
    </div>
  );
}

export function Entries(props: { changes: Change[]; zone: string; project?: string; issue?: string; timeOnly?: boolean }) {
  return (
    <ul class="entries">
      <For each={props.changes} keyed={(c) => c.id}>
        {(c) => <Entry change={c()} zone={props.zone} project={props.project} issue={props.issue} timeOnly={props.timeOnly} />}
      </For>
    </ul>
  );
}

function Entry(props: { change: Change; zone: string; project?: string; issue?: string; timeOnly?: boolean }) {
  const c = () => props.change;
  const who = () => by(c(), (id) => db.users[id]?.name);
  const when = () => new Date(c().at);
  const project = () => (c().projectId ? db.projects[c().projectId!] : undefined);
  /** In a task's own history the task goes without saying; another task that blocks it doesn't. */
  const own = () => !!props.issue && props.issue === c().issueId;
  const words = () => said(c(), own());
  const quoted = () => ["note", "log", "link"].includes(c().kind);
  /** Named already: by the panel, or by the page. */
  const title = () => (quoted() || (own() && c().kind === "task") || (c().kind === "project" && c().itemId === props.project) ? "" : c().title);
  return (
    <li data-live={c().id}>
      <time class="muted small" datetime={c().at} title={when().toLocaleString(undefined, { timeZone: props.zone, dateStyle: "full", timeStyle: "medium" })}>
        {props.issue && !props.timeOnly
          ? when().toLocaleString(undefined, { timeZone: props.zone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
          : when().toLocaleTimeString(undefined, { timeZone: props.zone, hour: "2-digit", minute: "2-digit" })}
      </time>
      <Show when={c().via === "agent"} fallback={<Avatar user={c().memberId ? db.users[c().memberId!] : undefined} size={20} />}>
        <span class="agenticon" title="An agent">
          <Icon name="spark" size={14} />
        </span>
      </Show>
      <div>
        <p>
          <Show when={!props.project && !props.issue && project()}>
            {(p) => (
              <button class="link" title={p().name} onClick={() => openProject(p().id)}>
                <ProjBadge project={p()} size="xs" title="" />
              </button>
            )}
          </Show>{" "}
          <b>{who()}</b> {words().lead}{" "}
          <Show when={words().key}>
            <Show when={c().issueId && db.issues[c().issueId!]} fallback={<span class="key">{c().key}</span>}>
              <button class="link key" onClick={() => openIssue(c().issueId!)}>
                {c().key}
              </button>
            </Show>{" "}
          </Show>
          {words().tail} {title()}
        </p>
        <Show when={quoted() && c().title}>
          <Show when={c().kind !== "link"} fallback={<p class="said">{c().title}</p>}>
            <Markdown text={c().title} class="said" />
          </Show>
        </Show>
        <For each={diffs(c())}>
          {(d) => (
            <Show
              when={d.long}
              fallback={
                <p class="diff small">
                  <span class="muted">{d.label}</span>{" "}
                  <Show when={d.from}>
                    <span class={d.from === "none" ? "muted" : "was"}>{d.from}</span> →{" "}
                  </Show>
                  {d.to}
                </p>
              }
            >
              <details class="diff small">
                <summary>
                  <span class="muted">{d.label}</span> edited
                </summary>
                <Show when={d.from}>
                  <p class="was">{d.from}</p>
                </Show>
                <p>{d.to}</p>
              </details>
            </Show>
          )}
        </For>
      </div>
    </li>
  );
}
