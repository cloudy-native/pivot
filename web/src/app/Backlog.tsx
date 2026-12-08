import { createEffect, createSignal, Match, Show, Switch } from "solid-js";
import { epicOf } from "../data/hierarchy";
import { Avatar, PriorityIcon, StatusPill, TypeIcon, VirtualList } from "./bits";
import { cursor, db, openId, openIssue, rankBetween, setCursor, setOverlay, updateIssue } from "./store";
import { backlogRows, sections, type Row } from "./views";

const ROW = 36;

export function Backlog() {
  let api: { scrollToIndex: (i: number) => void } | undefined;
  const [dropKey, setDropKey] = createSignal<string | null>(null);
  let dragId: string | null = null;

  // Keep the keyboard cursor in view.
  createEffect(
    () => {
      const id = cursor();
      return id ? backlogRows().findIndex((r) => r.kind === "i" && r.id === id) : -1;
    },
    (i) => {
      if (i >= 0) api?.scrollToIndex(i);
    },
  );

  function drop(target: Row) {
    const id = dragId;
    setDropKey(null);
    dragId = null;
    if (!id) return;
    const issue = db.issues[id];
    const sec = sections().find((s) => s.sprintId === target.sprintId)!;
    const list = sec.issues.filter((i) => i.id !== id);
    let idx = target.kind === "h" ? 0 : target.kind === "add" ? list.length : list.findIndex((i) => i.id === target.id);
    if (idx < 0) idx = list.length;
    const rank = rankBetween(list[idx - 1]?.rank, list[idx]?.rank);
    const moving = issue.sprintId !== target.sprintId;
    const where = target.sprintId ? db.sprints[target.sprintId].name : "Backlog";
    updateIssue(
      id,
      moving ? { sprintId: target.sprintId, rank } : { rank },
      { undo: moving ? `Moved ${issue.key} to ${where}` : `Reordered ${issue.key}`, silent: !moving },
    );
  }

  const over = (e: DragEvent, row: Row) => {
    if (!dragId) return;
    e.preventDefault();
    setDropKey(row.key);
  };
  const onDrop = (e: DragEvent, row: Row) => {
    e.preventDefault();
    drop(row);
  };

  return (
    <VirtualList
      class="backlog"
      items={backlogRows()}
      rowHeight={ROW}
      key={(r) => r.key}
      ref={(a) => (api = a)}
    >
      {(row) => (
        <Switch>
          <Match when={row().kind === "h" && row()}>
            {(r) => (
              <Header
                sprintId={r().sprintId}
                drop={dropKey() === r().key}
                onDragOver={(e) => over(e, r())}
                onDrop={(e) => onDrop(e, r())}
              />
            )}
          </Match>
          <Match when={row().kind === "i" && (row() as Extract<Row, { kind: "i" }>)}>
            {(r) => (
              <IssueRow
                id={r().id}
                drop={dropKey() === r().key}
                onDragStart={(e) => {
                  dragId = r().id;
                  e.dataTransfer!.effectAllowed = "move";
                  e.dataTransfer!.setData("text/plain", db.issues[r().id]?.key ?? "");
                }}
                onDragEnd={() => setDropKey((dragId = null))}
                onDragOver={(e) => over(e, r())}
                onDrop={(e) => onDrop(e, r())}
              />
            )}
          </Match>
          <Match when={row().kind === "add" && row()}>
            {(r) => (
              <button
                class={{ addrow: true, drop: dropKey() === r().key }}
                onClick={() => setOverlay({ kind: "create", sprintId: r().sprintId })}
                onDragOver={(e) => over(e, r())}
                onDrop={(e) => onDrop(e, r())}
              >
                + Create issue
              </button>
            )}
          </Match>
        </Switch>
      )}
    </VirtualList>
  );
}

function Header(props: {
  sprintId: string | null;
  drop: boolean;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
}) {
  const sprint = () => (props.sprintId ? db.sprints[props.sprintId] : undefined);
  const sec = () => sections().find((s) => s.sprintId === props.sprintId);
  const pts = () => sec()?.issues.reduce((n, i) => n + (i.points ?? 0), 0) ?? 0;
  const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
  return (
    <div class={{ sechead: true, drop: props.drop }} onDragOver={props.onDragOver} onDrop={props.onDrop}>
      <strong>{sprint()?.name ?? "Backlog"}</strong>
      <Show when={sprint()}>
        {(s) => (
          <>
            <Show when={s().state === "active"}>
              <span class="lozenge st-in_progress">Active</span>
            </Show>
            <span class="muted">
              {fmt(s().start)} – {fmt(s().end)}
            </span>
            <span class="muted ellipsis">{s().goal}</span>
          </>
        )}
      </Show>
      <span class="spacer" />
      <span class="muted">
        {sec()?.issues.length ?? 0} issues · {pts()} pts
      </span>
    </div>
  );
}

function IssueRow(props: {
  id: string;
  drop: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
}) {
  const i = () => db.issues[props.id];
  const epic = () => (i() ? epicOf(i()!, db.issues) : undefined);
  return (
    <Show when={i()}>
      {(issue) => (
        <div
          class={{ row: true, cur: cursor() === props.id, open: openId() === props.id, drop: props.drop }}
          draggable="true"
          onDragStart={props.onDragStart}
          onDragEnd={props.onDragEnd}
          onDragOver={props.onDragOver}
          onDrop={props.onDrop}
          onMouseDown={() => setCursor(props.id)}
          onClick={() => openIssue(props.id)}
        >
          <TypeIcon type={issue().type} />
          <span class="key">{issue().key}</span>
          <span class="summary">{issue().summary}</span>
          <Show when={epic()}>{(e) => <span class={`epic ep-${epicColor(e().id)}`}>{e().summary}</span>}</Show>
          <StatusPill status={issue().status} />
          <span class="pts">{issue().points ?? "–"}</span>
          <PriorityIcon priority={issue().priority} />
          <Avatar user={issue().assigneeId ? db.users[issue().assigneeId!] : undefined} />
        </div>
      )}
    </Show>
  );
}

export const epicColor = (id: string) => (Number(id.replace(/\D/g, "")) || id.length) % 5;
