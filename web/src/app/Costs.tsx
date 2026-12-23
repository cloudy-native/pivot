import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { costTable, type Spend } from "../data/costs";
import { dollars } from "../data/river";
import type { CostPage } from "../data/types";
import { ProjBadge } from "./bits";
import { Offline } from "./Changes";
import { db, go, openProject, repo, savedAt } from "./store";

/** History by session, or what the sessions cost. */
export const HistoryTabs = (props: { on: "history" | "cost" }) => (
  <nav class="seg" aria-label="History view">
    <For each={[["history", "Sessions"], ["cost", "Cost"]] as const}>
      {([view, label]) => (
        <button class={{ on: props.on === view }} onClick={() => go({ view })}>
          {label}
        </button>
      )}
    </For>
  </nav>
);

/** What agents said their sessions cost, by project and week. */
export function Costs() {
  return (
    <div class="changes costs">
      <Show when={repo.history} fallback={<Offline />}>
        <Table />
      </Show>
    </div>
  );
}

function Table() {
  const [page, setPage] = createSignal<CostPage | null>(null);
  const [error, setError] = createSignal("");
  createEffect(savedAt, () => {
    repo.history!.costs().then(
      (p) => (setPage(p), setError("")),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  });
  const table = createMemo(() => {
    const p = page();
    return p && costTable(p, (id) => !!db.projects[id]);
  });
  const week = (day: string, n: number) =>
    n === 0 ? "This week" : n === 1 ? "Last week" : new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <>
      <Show when={error()}>{(e) => <p class="err small">Couldn't load the costs: {e()}</p>}</Show>
      <Show when={table()} fallback={<Show when={!error()}><p class="muted small">Loading…</p></Show>}>
        {(t) => (
          <Show when={t().sum.total.said} fallback={<p class="muted">No session has said what it cost in the last {page()!.weeks.length} weeks. Agents report it when they wrap up, if they know it.</p>}>
            <table>
              <thead>
                <tr>
                  <th>Project</th>
                  <For each={page()!.weeks}>{(w, n) => <th class={{ older: n() > 1 }}>{week(w, n())}</th>}</For>
                  <th>{page()!.weeks.length} weeks</th>
                </tr>
              </thead>
              <tbody>
                <For each={t().rows} keyed={(r) => r.projectId}>
                  {(r) => (
                    <tr>
                      <th>
                        <Show when={db.projects[r().projectId]} fallback="No project">
                          {(p) => (
                            <button class="link" onClick={() => openProject(p().id, "about")}>
                              <ProjBadge project={p()} size="xs" title="" /> <span>{p().name}</span>
                            </button>
                          )}
                        </Show>
                      </th>
                      <For each={r().weeks}>{(s, n) => <Cell spend={s} older={n() > 1} />}</For>
                      <Cell spend={r().total} />
                    </tr>
                  )}
                </For>
              </tbody>
              <tfoot>
                <tr>
                  <th>All projects</th>
                  <For each={t().sum.weeks}>{(s, n) => <Cell spend={s} older={n() > 1} />}</For>
                  <Cell spend={t().sum.total} />
                </tr>
              </tfoot>
            </table>
            <p class="muted small">
              <Show when={t().sum.total.said < t().sum.total.sessions} fallback="Every session said what it cost.">
                Only {t().sum.total.said} of {t().sum.total.sessions} sessions said what they cost, so the real totals are higher. Agents report it when they wrap up, if they know it.
              </Show>{" "}
              Weeks start on Monday, and a session counts in the week it started.
            </p>
          </Show>
        )}
      </Show>
    </>
  );
}

/** An amount, with how many sessions it is from when some didn't say. */
function Cell(props: { spend: Spend; older?: boolean }) {
  const s = () => props.spend;
  return (
    <td class={{ older: !!props.older }}>
      <Show when={s().usd !== null} fallback={<span class="muted">{s().sessions ? "?" : "–"}</span>}>
        {dollars(s().usd ?? 0)}
      </Show>
      <Show when={s().said < s().sessions}>
        <small class="muted">
          {s().said} of {s().sessions}
        </small>
      </Show>
    </td>
  );
}
