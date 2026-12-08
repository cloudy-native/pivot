import { createSignal, For, Show } from "solid-js";
import type { Status } from "../data/types";
import { STATUS_LABEL, STATUSES } from "../data/types";
import { epicOf } from "../data/hierarchy";
import { Avatar, PriorityIcon, TypeIcon } from "./bits";
import { epicColor } from "./Backlog";
import { activeSprint, cursor, db, openId, openIssue, rankBetween, setCursor, setOverlay, updateIssue } from "./store";
import { boardColumns } from "./views";

export function Board() {
  type Target = { status: Status; before: string | null } | null;
  const [drop, setDropSig] = createSignal<Target>(null);
  // Mirror in a plain variable: signal reads lag until flush, drop must not.
  let target: Target = null;
  const setDrop = (t: Target) => setDropSig((target = t));
  let dragId: string | null = null;

  function commit() {
    const d = target;
    const id = dragId;
    setDrop(null);
    dragId = null;
    if (!d || !id) return;
    const issue = db.issues[id];
    const list = boardColumns()[d.status].filter((i) => i.id !== id);
    let idx = d.before ? list.findIndex((i) => i.id === d.before) : list.length;
    if (idx < 0) idx = list.length;
    const rank = rankBetween(list[idx - 1]?.rank, list[idx]?.rank);
    if (issue.status === d.status) updateIssue(id, { rank }, { undo: `Reordered ${issue.key}`, silent: true });
    else updateIssue(id, { status: d.status, rank }, { undo: `${issue.key} → ${STATUS_LABEL[d.status]}` });
  }

  return (
    <Show
      when={activeSprint()}
      fallback={<p class="empty">No active sprint. Start one from the backlog.</p>}
    >
      <div class="board">
        <For each={STATUSES}>
          {(status) => (
            <section
              class={{ col: true, dropcol: drop()?.status === status && !drop()?.before }}
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("colbody"))
                  setDrop({ status, before: null });
              }}
              onDrop={(e) => {
                e.preventDefault();
                commit();
              }}
            >
              <header>
                {STATUS_LABEL[status]} <span class="muted">{boardColumns()[status].length}</span>
              </header>
              <div class="colbody">
                <For each={boardColumns()[status]}>
                  {(issue) => (
                    <article
                      class={{
                        bcard: true,
                        cur: cursor() === issue.id,
                        open: openId() === issue.id,
                        dropbefore: drop()?.before === issue.id,
                      }}
                      draggable="true"
                      onDragStart={(e) => {
                        dragId = issue.id;
                        e.dataTransfer!.effectAllowed = "move";
                        e.dataTransfer!.setData("text/plain", issue.key);
                      }}
                      onDragEnd={() => {
                        dragId = null;
                        setDrop(null);
                      }}
                      onDragOver={(e) => {
                        if (!dragId) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        const after = e.clientY > r.top + r.height / 2;
                        const list = boardColumns()[status];
                        const next = after ? list[list.findIndex((i) => i.id === issue.id) + 1]?.id ?? null : issue.id;
                        setDrop({ status, before: next });
                      }}
                      onMouseDown={() => setCursor(issue.id)}
                      onClick={() => openIssue(issue.id)}
                    >
                      <p>{issue.summary}</p>
                      <Show when={epicOf(issue, db.issues)}>
                        {(e) => <span class={`epic ep-${epicColor(e().id)}`}>{e().summary}</span>}
                      </Show>
                      <footer>
                        <TypeIcon type={issue.type} />
                        <span class="key">{issue.key}</span>
                        <span class="spacer" />
                        <span class="pts">{issue.points ?? ""}</span>
                        <PriorityIcon priority={issue.priority} />
                        <Avatar user={issue.assigneeId ? db.users[issue.assigneeId] : undefined} />
                      </footer>
                    </article>
                  )}
                </For>
                <Show when={status === "todo"}>
                  <button class="addrow" onClick={() => setOverlay({ kind: "create", sprintId: activeSprint()!.id })}>
                    + Create issue
                  </button>
                </Show>
              </div>
            </section>
          )}
        </For>
      </div>
    </Show>
  );
}
