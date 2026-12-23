import { createEffect, createSignal, For, Show } from "solid-js";
import { byTask, dollars, duration, headline, spent } from "../data/river";
import type { HistoryItem, HistoryPage } from "../data/types";
import { ProjBadge } from "./bits";
import { db, go, me, openIssue, repo, savedAt } from "./store";

const LIMIT = 50;
/** Sessions shown before "Show more". */
const FEW = 5;
/** Tasks named with each session. */
const TASKS = 6;

/** What agents did since yesterday morning: each session with the tasks it touched and its cost. Online only, since the demo records no history. */
export function Recent() {
  return (
    <Show when={repo.history}>
      <Sessions />
    </Show>
  );
}

function Sessions() {
  const [page, setPage] = createSignal<HistoryPage | null>(null);
  const [error, setError] = createSignal("");
  const [all, setAll] = createSignal(false);
  let turn = 0;
  const read = async () => {
    const mine = ++turn;
    try {
      const p = await repo.history!.sessions({ since: "yesterday", agents: true, limit: LIMIT });
      if (mine !== turn) return;
      setPage(p);
      setError("");
    } catch (e) {
      if (mine === turn) setError(e instanceof Error ? e.message : String(e));
    }
  };
  createEffect(savedAt, () => void read());
  const items = () => page()?.items ?? [];
  return (
    <section class="box recent">
      <header>
        <h2>Since yesterday</h2>
        <Show when={items().length}>
          <span class="count">
            {items().length}
            {page()?.next ? "+" : ""}
          </span>
          <span class="muted small">{spent(items())}</span>
        </Show>
        <span class="spacer" />
        <button class="link small" onClick={() => go({ view: "history" })}>
          History
        </button>
      </header>
      <Show when={error()}>{(e) => <p class="err small">Couldn't load what agents did: {e()}</p>}</Show>
      <Show when={page()} fallback={<Show when={!error()}><p class="muted small">Loading…</p></Show>}>
        <Show when={items().length} fallback={<p class="muted">No agent has worked since yesterday.</p>}>
          <ul class="plain">
            <For each={all() ? items() : items().slice(0, FEW)} keyed={(i) => i.id}>
              {(i) => <Session item={i()} />}
            </For>
          </ul>
          <Show when={items().length > FEW}>
            <button class="link small" onClick={() => setAll(!all())}>
              {all() ? "Show fewer" : `Show ${items().length - FEW} more`}
            </button>
          </Show>
        </Show>
      </Show>
    </section>
  );
}

function Session(props: { item: HistoryItem }) {
  const it = () => props.item;
  const project = () => db.projects[it().projectId ?? ""];
  const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { timeZone: me()?.timeZone || "UTC", hour: "2-digit", minute: "2-digit" });
  const tasks = () => byTask(it()).filter((t) => t.id);
  const facts = () => [
    it().state === "running" ? "Running" : it().state === "stopped" ? "Didn’t wrap up" : "",
    it().agent || "An agent",
    duration(it(), time),
    it().costUsd == null ? "" : dollars(it().costUsd!),
  ];
  return (
    <li>
      <Show when={project()} fallback={<span class="projicon sm rvnone" title="No project, or one that is gone" />}>
        {(p) => <ProjBadge project={p()} size="sm" title={p().name} />}
      </Show>
      <div>
        <p>{headline(it())}</p>
        <p class="muted small">{facts().filter(Boolean).join(" · ")}</p>
        <Show when={tasks().length}>
          <p class="touched">
            <For each={tasks().slice(0, TASKS)} keyed={(t) => t.id}>
              {(t) => (
                <Show when={db.issues[t().id]} fallback={<span class="muted small">{t().key} (deleted)</span>}>
                  {(i) => (
                    <button class="ghost small" title={i().summary} onClick={() => openIssue(i().id)}>
                      {i().key} <Show when={t().to}>{(to) => <span class="muted">→ {to()}</span>}</Show>
                    </button>
                  )}
                </Show>
              )}
            </For>
            <Show when={tasks().length > TASKS}>
              <span class="muted small">and {tasks().length - TASKS} more</span>
            </Show>
          </p>
        </Show>
      </div>
    </li>
  );
}
