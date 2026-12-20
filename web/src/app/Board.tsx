import { createSignal, For, Show } from "solid-js";
import { epicOf } from "../data/hierarchy";
import type { Issue, Status } from "../data/types";
import { STATUS_LABEL, STATUSES } from "../data/types";
import { Avatar, PriorityIcon, TypeIcon } from "./bits";
import { epicColor } from "./Backlog";
import { activeSprint, cursor, db, openId, openIssue, rankBetween, setCursor, setOverlay, updateIssue } from "./store";
import {
  boardColumns,
  boardGroup,
  boardLanes,
  isCollapsed,
  setAllCollapsed,
  setBoardGroup,
  toggleLane,
  type Lane,
} from "./views";

/**
 * Sprint board. Grouped by epic by default: one swimlane per epic (epic rank
 * order, "No epic" last), collapsible. Drag changes status and order within a
 * lane; a card's lane follows its parent, so cross-lane drops keep the epic.
 */
export function Board() {
  type Target = { lane: string; status: Status; before: string | null } | null;
  const [drop, setDropSig] = createSignal<Target>(null);
  // Mirror in a plain variable: signal reads lag until flush, drop must not.
  let target: Target = null;
  const setDrop = (t: Target) => setDropSig((target = t));
  let dragId: string | null = null;

  const laneList = (laneId: string, status: Status) =>
    boardLanes().find((l) => l.id === laneId)?.cols[status] ?? boardColumns()[status];

  function commit() {
    const d = target;
    const id = dragId;
    setDrop(null);
    dragId = null;
    if (!d || !id) return;
    const issue = db.issues[id];
    const list = laneList(d.lane, d.status).filter((i) => i.id !== id);
    let idx = d.before ? list.findIndex((i) => i.id === d.before) : list.length;
    if (idx < 0) idx = list.length;
    const rank = rankBetween(list[idx - 1]?.rank, list[idx]?.rank);
    if (issue.status === d.status) updateIssue(id, { rank }, { undo: `Reordered ${issue.key}`, silent: true });
    else updateIssue(id, { status: d.status, rank }, { undo: `${issue.key} → ${STATUS_LABEL[d.status]}` });
  }

  const Card = (p: { issue: Issue; lane: string; status: Status }) => {
    const issue = () => p.issue;
    return (
      <article
        class={{
          bcard: true,
          cur: cursor() === issue().id,
          open: openId() === issue().id,
          dropbefore: drop()?.before === issue().id,
        }}
        draggable="true"
        onDragStart={(e) => {
          dragId = issue().id;
          e.dataTransfer!.effectAllowed = "move";
          e.dataTransfer!.setData("text/plain", issue().key);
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
          const list = laneList(p.lane, p.status);
          const next = after ? (list[list.findIndex((i) => i.id === issue().id) + 1]?.id ?? null) : issue().id;
          setDrop({ lane: p.lane, status: p.status, before: next });
        }}
        onMouseDown={() => setCursor(issue().id)}
        onClick={() => openIssue(issue().id)}
      >
        <p>{issue().summary}</p>
        <Show when={boardGroup() === "none" && epicOf(issue(), db.issues)}>
          {(e) => <span class={`epic ep-${epicColor(e().id)}`}>{e().summary}</span>}
        </Show>
        <Show when={issue().parentId && issue().type !== "story" ? db.issues[issue().parentId!] : undefined}>
          {(s) => (
            <span class="muted small ellipsis" title={s().summary}>
              ↳ {s().key} {s().summary}
            </span>
          )}
        </Show>
        <footer>
          <TypeIcon type={issue().type} />
          <span class="key">{issue().key}</span>
          <span class="spacer" />
          <PriorityIcon priority={issue().priority} />
          <Show when={issue().points != null}>
            <span class="pts">{issue().points} pts</span>
          </Show>
          <Avatar user={issue().assigneeId ? db.users[issue().assigneeId!] : undefined} />
        </footer>
      </article>
    );
  };

  const Cells = (p: { lane: Lane; first: boolean }) => (
    <div class="lanecols">
      <For each={STATUSES}>
        {(status) => (
          <section
            class={{ col: true, dropcol: drop()?.lane === p.lane.id && drop()?.status === status && !drop()?.before }}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("colbody"))
                setDrop({ lane: p.lane.id, status, before: null });
            }}
            onDrop={(e) => {
              e.preventDefault();
              commit();
            }}
          >
            <div class="colbody">
              <For each={p.lane.cols[status]}>{(issue) => <Card issue={issue} lane={p.lane.id} status={status} />}</For>
              <Show when={status === "todo" && p.first}>
                <button class="addrow" onClick={() => setOverlay({ kind: "create", sprintId: activeSprint()!.id })}>
                  + Create issue
                </button>
              </Show>
            </div>
          </section>
        )}
      </For>
    </div>
  );

  return (
    <Show when={activeSprint()} fallback={<p class="empty">No active sprint. Start one from the backlog.</p>}>
      <div class="boardwrap">
        <div class="boardbar">
          <span class="muted small">Group by</span>
          <div class="seg">
            <button class={{ on: boardGroup() === "epic" }} onClick={() => setBoardGroup("epic")}>
              Epic
            </button>
            <button class={{ on: boardGroup() === "none" }} onClick={() => setBoardGroup("none")}>
              None
            </button>
          </div>
          <Show when={boardGroup() === "epic"}>
            <button class="ghost small" onClick={() => setAllCollapsed(false)}>
              Expand all
            </button>
            <button class="ghost small" onClick={() => setAllCollapsed(true)}>
              Collapse all
            </button>
          </Show>
        </div>
        <div class={{ board: true, grouped: boardGroup() === "epic" }}>
          <div class="colheads">
            <For each={STATUSES}>
              {(s) => (
                <header class={`sh-${s}`}>
                  {STATUS_LABEL[s]} <span class="count">{boardColumns()[s].length}</span>
                </header>
              )}
            </For>
          </div>
          <For each={boardLanes()}>
            {(lane, i) => (
              <div class={{ lane: true, collapsed: lane.id !== "all" && isCollapsed(lane.id) }}>
                <Show when={lane.id !== "all"}>
                  <button
                    class="lanehead"
                    aria-expanded={isCollapsed(lane.id) ? "false" : "true"}
                    onClick={() => toggleLane(lane.id)}
                  >
                    <span class="caret">{isCollapsed(lane.id) ? "▸" : "▾"}</span>
                    <Show when={lane.epic} fallback={<b>No epic</b>}>
                      {(e) => (
                        <>
                          <span class={`epic ep-${epicColor(e().id)}`}>{e().summary}</span>
                          <span
                            class="key link"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              openIssue(e().id);
                            }}
                          >
                            {e().key}
                          </span>
                        </>
                      )}
                    </Show>
                    <span class="muted small">
                      {lane.done} of {lane.count} done · {lane.points} pts
                    </span>
                    <span class="lanebar" aria-hidden="true">
                      <span style={{ width: `${lane.count ? (100 * lane.done) / lane.count : 0}%` }} />
                    </span>
                  </button>
                </Show>
                <Show when={lane.id === "all" || !isCollapsed(lane.id)}>
                  <Cells lane={lane} first={i() === 0} />
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
