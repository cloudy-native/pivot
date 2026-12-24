import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { Issue, IssuePatch, Milestone, PlaceKind, Project, Status } from "../data/types";
import { isFiltering, matches } from "../data/filter";
import { byDue, openBlockers } from "../data/rules";
import { FilterBar, projectFilter, setProjectFilter } from "./Filters";
import { CameOut, milestoneArtifacts, MilestoneChip, MilestoneHead, MilestoneStrip } from "./Milestones";
import { placeIn } from "./order";
import { ARTIFACT_KINDS, FLOW, isOpen, PLACE_KINDS, PLACE_LABEL, STAGE_LABEL, STATUS_LABEL } from "../data/types";
import { badgeError, BadgeEditor, BlockedMark, Icon, PriorityIcon, ProjBadge, relDay, relTime, StagePill, StatusPill, TypeIcon } from "./bits";
import { Changes } from "./Changes";
import { ExportButtons } from "./Export";
import {
  createArtifact,
  createIssue,
  createMilestone,
  createPlace,
  createTrack,
  cursor,
  db,
  deleteArtifact,
  deletePlace,
  deleteProject,
  inToday,
  loadSessions,
  mergeProject,
  openId,
  openIssue,
  openProject,
  projectIssues,
  projects,
  projectTracks,
  route,
  setOverlay,
  today,
  updateIssue,
  closeMilestone,
  updateArtifact,
  updateMilestone,
  updateProject,
  updateTrack,
} from "./store";

export function ProjectView(props: { project: Project }) {
  const tab = () => {
    const r = route();
    return r.view === "project" ? r.tab : "work";
  };
  const p = () => props.project;
  return (
    <div class="projview">
      <header class="phead">
        <ProjBadge project={p()} size="lg" title={`${p().name} · tasks are ${p().key}-1, ${p().key}-2…`} />
        <input
          class="pname"
          aria-label="Project name"
          value={p().name}
          onChange={(e) => {
            const v = e.currentTarget.value.trim();
            if (v && v !== p().name) updateProject(p().id, { name: v });
          }}
        />
        <button class="ghost stagebtn" title="Change stage" onClick={() => setOverlay({ kind: "stage", projectId: p().id, stage: p().stage })}>
          <StagePill stage={p().stage} /> <span class="muted small">since {relDay(p().stageAt, today())}</span>
        </button>
        <span class="spacer" />
        <nav class="seg" aria-label="Project view">
          <For each={[["work", "Tasks"], ["board", "Board"], ["history", "History"], ["about", "Project"]] as const}>
            {([t, label]) => (
              <button class={{ on: tab() === t }} onClick={() => openProject(p().id, t)}>
                {label}
              </button>
            )}
          </For>
        </nav>
      </header>
      <Show when={p().stageNote && ["paused", "abandoned", "retired"].includes(p().stage)}>
        <p class="stagenote">
          <b>{STAGE_LABEL[p().stage]}:</b> {p().stageNote}
          <Show when={p().wakeOn}>{(w) => <> · wakes {relDay(w(), today())}</>}</Show>
        </p>
      </Show>
      <Show when={tab() === "work" || tab() === "board"}>
        <MilestoneStrip project={p()} />
      </Show>
      <Switch>
        <Match when={tab() === "work"}>
          <WorkList project={p()} />
        </Match>
        <Match when={tab() === "board"}>
          <Board project={p()} />
        </Match>
        <Match when={tab() === "history"}>
          <Changes project={p()} />
        </Match>
        <Match when={tab() === "about"}>
          <About project={p()} />
        </Match>
      </Switch>
    </div>
  );
}

/** Row drag state shared by a task list's groups. */
interface RowDnd {
  drag: () => string | null;
  before: () => string | null;
  start: (id: string) => void;
  end: () => void;
  /** Pointer is over this row: drop before it or after it. */
  hover: (id: string, items: Issue[], upper: boolean) => void;
}

/** What the list and the board group by, remembered on this device. */
const remembered = <T extends string>(key: string, start: T, all: readonly T[]) => {
  const was = localStorage.getItem(key) as T;
  const [get, set] = createSignal({ by: all.includes(was) ? was : start });
  return [() => get().by, (by: T) => (set({ by }), localStorage.setItem(key, by))] as const;
};
const [listGroup, setListGroup] = remembered("pivot.list.group", "track", ["track", "milestone"]);
const [boardGroup, setBoardGroup] = remembered("pivot.board.group", "none", ["none", "track", "milestone"]);

/** The part of a task that says which group it is in. */
const groupField = (by: string) => (by === "milestone" ? "milestoneId" : "trackId");
/** The groups to show: active ones, plus finished ones that still have open work. */
const projectGroups = (projectId: string, by: string, hasOpen: (id: string) => boolean) =>
  by === "milestone"
    ? Object.values(db.milestones)
        .filter((m) => m.projectId === projectId && (m.state === "open" || hasOpen(m.id)))
        .sort(byDue)
    : projectTracks(projectId).filter((t) => t.state === "active" || hasOpen(t.id));

/** Tasks grouped by track or milestone; Later and closed work fold away. Drag a row to another group, or within one to reorder. */
function WorkList(props: { project: Project }) {
  const [showClosed, setShowClosed] = createSignal(false);
  const [drag, setDrag] = createSignal<string | null>(null);
  /** Group under the pointer: a track or milestone id, "" for neither, or "later". */
  const [overGroup, setOverGroup] = createSignal<string | null>(null);
  const [before, setBefore] = createSignal<string | null>(null);
  const end = () => {
    setDrag(null);
    setOverGroup(null);
    setBefore(null);
  };
  const dnd: RowDnd = {
    drag,
    before,
    start: setDrag,
    end,
    hover: (id, items, upper) => {
      const k = items.findIndex((x) => x.id === id);
      setBefore(upper ? id : (items[k + 1]?.id ?? null));
    },
  };
  const field = () => groupField(listGroup());
  /** Drop into a group (null = no track or milestone) or into Later. */
  const drop = (target: { id: string | null; name: string } | "later", items: Issue[]) => {
    const id = drag();
    const at = before();
    end();
    const i = id ? db.issues[id] : undefined;
    if (!i || at === i.id) return;
    const patch: IssuePatch = {};
    if (target === "later") {
      if (i.status !== "later" && isOpen(i.status)) patch.status = "later";
    } else {
      if ((i[field()] ?? null) !== target.id) patch[field()] = target.id;
      // Out of Later and into a group means it's on the list again.
      if (i.status === "later") patch.status = "ready";
    }
    const { rank, moved } = placeIn(items, i.id, at);
    if (moved || Object.keys(patch).length) patch.rank = rank;
    if (!Object.keys(patch).length) return;
    const undo = target === "later" ? `${i.key} → Later` : field() in patch ? `${i.key} → ${target.name}` : `Moved ${i.key}`;
    updateIssue(i.id, patch, { undo });
  };
  const zone = (key: string, target: Parameters<typeof drop>[0], items: () => Issue[]) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag()) return;
      e.preventDefault();
      if (overGroup() !== key) setOverGroup(key);
      const t = e.target as HTMLElement;
      if (!t.closest("li.row")) setBefore(null);
    },
    onDragLeave: (e: DragEvent) => {
      const cur = e.currentTarget as HTMLElement;
      if (overGroup() === key && !cur.contains(e.relatedTarget as Node | null)) setOverGroup(null);
    },
    onDrop: (e: DragEvent) => (e.preventDefault(), drop(target, items())),
  });
  const [newTrack, setNewTrack] = createSignal("");
  const all = () => projectIssues(props.project.id);
  const filter = () => projectFilter(props.project.id);
  const filtering = () => isFiltering(filter());
  const groups = createMemo(() => {
    const by = listGroup();
    const k = groupField(by);
    const found = projectGroups(props.project.id, by, (id) => all().some((i) => i[k] === id && isOpen(i.status)));
    const f = filter();
    // Asking for a status shows it, also when it is one that is folded away.
    const shown = (i: Issue) => matches(i, f, db.milestones) && (showClosed() || !!f.status || (isOpen(i.status) && i.status !== "later"));
    const out = found.map((g) => ({ id: g.id as string | null, name: g.name, state: g.state as string, items: all().filter((i) => i[k] === g.id && shown(i)) }));
    out.push({ id: null, name: found.length ? `No ${by}` : "Tasks", state: "active", items: all().filter((i) => !found.some((g) => g.id === i[k]) && shown(i)) });
    return filtering() ? out.filter((g) => g.items.length) : out;
  });
  const later = () => all().filter((i) => i.status === "later" && matches(i, filter(), db.milestones));
  const foldLater = () => !showClosed() && !filter().status;
  const closed = () => all().filter((i) => !isOpen(i.status)).length;
  return (
    <div class="work">
      <div class="workbar">
        <FilterBar items={all()} filter={filter()} onChange={(f) => setProjectFilter(props.project.id, f)} />
        <GroupBy value={listGroup()} options={["track", "milestone"]} onChange={setListGroup} />
        <span class="muted small">
          {all().filter((i) => isOpen(i.status)).length} open · {all().filter((i) => i.status === "later").length} later · {closed()} closed
        </span>
        <span class="spacer" />
        <div class="workadd">
          <label class="check small">
            <input type="checkbox" checked={showClosed()} onChange={(e) => setShowClosed(e.currentTarget.checked)} /> Show later and closed
          </label>
          <form
            class="addtrack"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newTrack().trim();
              if (name) (listGroup() === "track" ? createTrack(props.project.id, name) : createMilestone(props.project.id, name, null)).then((made) => made && setNewTrack(""));
            }}
          >
            <input placeholder={`New ${listGroup()}…`} value={newTrack()} onInput={(e) => setNewTrack(e.currentTarget.value)} aria-label={`New ${listGroup()}`} />
          </form>
        </div>
      </div>
      {/* By id: the groups are rebuilt on every change, and new sections would lose the scroll position. */}
      <For each={groups()} keyed={(g) => g.id ?? ""}>
        {(g) => (
          <section class={{ trackgroup: true, dropzone: !!drag() && overGroup() === (g().id ?? "") }} {...zone(g().id ?? "", { id: g().id, name: g().name }, () => g().items)}>
            <header>
              <Show when={db.milestones[g().id ?? ""]}>{(m) => <MilestoneHead milestone={m()} />}</Show>
              <Show when={db.tracks[g().id ?? ""]} fallback={<Show when={!g().id}><b>{g().name}</b></Show>}>
                <input
                  class="trackname"
                  aria-label="Track name"
                  value={g().name}
                  onChange={(e) => {
                    const v = e.currentTarget.value.trim();
                    if (v && v !== g().name) updateTrack(g().id!, { name: v });
                  }}
                />
                <select
                  class="small"
                  aria-label="Track state"
                  value={g().state}
                  onChange={(e) => updateTrack(g().id!, { state: e.currentTarget.value as never })}
                >
                  <option value="active">Active</option>
                  <option value="done">Done</option>
                  <option value="dropped">Dropped</option>
                  <option value="superseded">Superseded</option>
                </select>
              </Show>
              <Show when={!db.milestones[g().id ?? ""]}>
                <span class="muted small">{g().items.length}</span>
              </Show>
            </header>
            <ul class="rows">
              <For each={g().items}>{(i) => <TaskRow issue={i} dnd={dnd} items={() => g().items} noMilestone={!!g().id && listGroup() === "milestone"} />}</For>
            </ul>
            {/* A new task may not match, and would seem to vanish. */}
            <Show when={!filtering()}>
              <AddRow projectId={props.project.id} group={{ [field()]: g().id }} />
            </Show>
          </section>
        )}
      </For>
      <Show when={filtering() && !groups().length && !(foldLater() && later().length)}>
        <p class="muted">No task matches.</p>
      </Show>
      <Show when={foldLater() && later().length}>
        <section class={{ trackgroup: true, dropzone: !!drag() && overGroup() === "later" }} {...zone("later", "later", later)}>
          <header>
            <b>Later</b>
            <span class="muted small">{later().length}</span>
          </header>
          <ul class="rows">
            <For each={later()}>{(i) => <TaskRow issue={i} dnd={dnd} items={later} />}</For>
          </ul>
        </section>
      </Show>
    </div>
  );
}

export function TaskRow(props: { issue: Issue; dnd?: RowDnd; items?: () => Issue[]; noMilestone?: boolean }) {
  const i = () => props.issue;
  const ms = () => (i().milestoneId ? db.milestones[i().milestoneId!] : undefined);
  const d = () => props.dnd;
  return (
    <li
      data-nav={i().id}
      tabindex="0"
      class={{
        row: true,
        cur: cursor() === i().id,
        open: openId() === i().id,
        closed: !isOpen(i().status),
        dragging: d()?.drag() === i().id,
        dropbefore: !!d()?.drag() && d()?.before() === i().id && d()?.drag() !== i().id,
      }}
      draggable={d() ? "true" : undefined}
      onDragStart={(e) => {
        d()?.start(i().id);
        e.dataTransfer?.setData("text/plain", i().key);
      }}
      onDragEnd={() => d()?.end()}
      onDragOver={(e) => {
        if (!d()?.drag() || !props.items) return;
        const r = e.currentTarget.getBoundingClientRect();
        d()!.hover(i().id, props.items(), e.clientY < r.top + r.height / 2);
      }}
      onClick={() => openIssue(i().id)}
    >
      <TypeIcon type={i().type} />
      <span class="key">{i().key}</span>
      <span class="summary">
        <BlockedMark by={openBlockers(i(), db.blockers, db.issues)} />
        {i().summary}
      </span>
      <span class="meta">
        <Show when={i().status === "needs_you" && i().needsWhere}>
          <span class="where">@ {i().needsWhere}</span>
        </Show>
        <Show when={i().doneWhen.length}>
          <span class="muted small" title="Done-when checks with evidence">
            ✓{i().doneWhen.filter((c) => c.evidence).length}/{i().doneWhen.length}
          </span>
        </Show>
        <Show when={!props.noMilestone && ms()}>{(m) => <MilestoneChip milestone={m()} />}</Show>
        <For each={i().labels}>{(l) => <span class="tasklabel">{l}</span>}</For>
        <Show when={inToday(i().id)}>
          <span class="todaymark" title="On Today">
            <Icon name="star" size={12} />
          </span>
        </Show>
      </span>
      <PriorityIcon priority={i().priority} />
      <StatusPill status={i().status} />
    </li>
  );
}

/** How to group, as a menu. */
function GroupBy<T extends string>(props: { value: T; options: readonly T[]; onChange: (v: T) => void }) {
  const label = (v: T) => (v === "none" ? "No groups" : `By ${v}`);
  return (
    <select class="groupby" aria-label="Group tasks" value={props.value} onChange={(e) => props.onChange(e.currentTarget.value as T)}>
      <For each={props.options}>{(v) => <option value={v}>{label(v)}</option>}</For>
    </select>
  );
}

function AddRow(props: { projectId: string; group: Pick<IssuePatch, "trackId" | "milestoneId"> }) {
  const [v, setV] = createSignal("");
  return (
    <form
      class="addrowform"
      onSubmit={(e) => {
        e.preventDefault();
        const s = v().trim();
        if (!s) return;
        createIssue({ projectId: props.projectId, ...props.group, summary: s, rank: Date.now() });
        setV("");
      }}
    >
      <input placeholder="+ Add task" value={v()} onInput={(e) => setV(e.currentTarget.value)} aria-label="Add task" />
    </form>
  );
}

/** Board lane: one per shown track or milestone, "" for neither, "*" for everything (ungrouped). */
interface Lane {
  key: string;
  name: string;
  cells: Record<Status, Issue[]>;
}

/**
 * The flow as columns, optionally in one swimlane per track or milestone. Drag a card to
 * change its status, its track or milestone (across lanes), or its place in the cell (rank, saved).
 */
function Board(props: { project: Project }) {
  const [drag, setDrag] = createSignal<string | null>(null);
  /** The cell under the pointer: status column and lane. */
  const [over, setOver] = createSignal<{ s: Status; lane: string } | null>(null);
  /** Drop goes before this card; null means the end of the cell. */
  const [before, setBefore] = createSignal<string | null>(null);
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
  const filter = () => projectFilter(props.project.id);
  const emptyCells = () => Object.fromEntries(FLOW.map((s) => [s, [] as Issue[]])) as Record<Status, Issue[]>;
  const finish = (cells: Record<Status, Issue[]>) => {
    cells.done = cells.done.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 15);
    return cells;
  };
  const lanes = createMemo<Lane[]>(() => {
    // The columns are the statuses, so that part of the filter is for the list.
    const f = { ...filter(), status: "" as const };
    const all = projectIssues(props.project.id).filter((i) => FLOW.includes(i.status) && matches(i, f, db.milestones));
    const by = boardGroup();
    if (by === "none") {
      const cells = emptyCells();
      for (const i of all) cells[i.status].push(i);
      return [{ key: "*", name: "", cells: finish(cells) }];
    }
    const k = groupField(by);
    const found = projectGroups(props.project.id, by, (id) => all.some((i) => i[k] === id && i.status !== "done"));
    const out: Lane[] = found.map((g) => ({ key: g.id, name: g.name, cells: emptyCells() }));
    out.push({ key: "", name: `No ${by}`, cells: emptyCells() });
    const byKey = new Map(out.map((l) => [l.key, l]));
    for (const i of all) {
      // A finished group's done cards stay out of the way rather than land in the last lane.
      const id = i[k];
      const lane = id && (db.tracks[id] ?? db.milestones[id]) ? byKey.get(id) : byKey.get("");
      lane?.cells[i.status].push(i);
    }
    for (const l of out) finish(l.cells);
    return out;
  });
  const count = (s: Status) => lanes().reduce((n, l) => n + l.cells[s].length, 0);
  const end = () => {
    setDrag(null);
    setOver(null);
    setBefore(null);
  };
  const drop = (s: Status, lane: Lane) => {
    const id = drag();
    const at = before();
    end();
    const i = id ? db.issues[id] : undefined;
    if (!i) return;
    const patch: IssuePatch = {};
    if (i.status !== s) patch.status = s;
    const k = groupField(boardGroup());
    const group = lane.key === "*" ? i[k] : lane.key || null;
    if ((group ?? null) !== (i[k] ?? null)) patch[k] = group;
    // Done is shown newest first, so a place in it means nothing: only status and group change.
    if (s !== "done" && at !== i.id) {
      const { rank, moved } = placeIn(lane.cells[s], i.id, at);
      if (moved || Object.keys(patch).length) patch.rank = rank;
    }
    if (!Object.keys(patch).length) return;
    const undo =
      k in patch
        ? `${i.key} → ${lane.name}${patch.status ? `, ${STATUS_LABEL[s]}` : ""}`
        : patch.status
          ? `${i.key} → ${STATUS_LABEL[s]}`
          : `Moved ${i.key}`;
    updateIssue(i.id, patch, { undo });
  };
  const toggle = (key: string) => {
    const next = new Set(folded());
    if (!next.delete(key)) next.add(key);
    setFolded(next);
  };
  const cellCols = (lane: () => Lane) => (
    <div class="lanecols">
      <For each={FLOW}>
        {(s) => (
          <div
            class={{ col: true, dropcol: over()?.s === s && over()?.lane === lane().key && !before() }}
            data-status={STATUS_LABEL[s]}
            onDragOver={(e) => {
              e.preventDefault();
              const o = over();
              if (o?.s !== s || o.lane !== lane().key) setOver({ s, lane: lane().key });
              if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("colbody")) setBefore(null);
            }}
            onDragLeave={(e) => {
              const o = over();
              if (o?.s === s && o.lane === lane().key && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
            }}
            onDrop={(e) => (e.preventDefault(), drop(s, lane()))}
          >
            <div class="colbody">
              <For each={lane().cells[s]}>
                {(i) => (
                  <div
                    class={{ bcard: true, cur: cursor() === i.id, open: openId() === i.id, dropbefore: !!drag() && before() === i.id && drag() !== i.id, dragging: drag() === i.id }}
                    data-nav={i.id}
                    tabindex="0"
                    draggable="true"
                    onDragStart={(e) => (setDrag(i.id), e.dataTransfer?.setData("text/plain", i.key))}
                    onDragEnd={end}
                    onDragOver={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const list = lane().cells[s];
                      const k = list.findIndex((x) => x.id === i.id);
                      setBefore(e.clientY < r.top + r.height / 2 ? i.id : (list[k + 1]?.id ?? null));
                    }}
                    onClick={() => openIssue(i.id)}
                  >
                    <p>{i.summary}</p>
                    <BlockedMark by={openBlockers(i, db.blockers, db.issues)} />
                    <Show when={i.status === "needs_you" && i.needsWhere}>
                      <span class="where small">@ {i.needsWhere}</span>
                    </Show>
                    {/* Beside the labels, where it can wrap: the footer is one line. */}
                    <Show when={i.labels.length || (boardGroup() !== "milestone" && db.milestones[i.milestoneId ?? ""])}>
                      <div class="tasklabels">
                        <Show when={boardGroup() !== "milestone" && db.milestones[i.milestoneId ?? ""]}>{(m) => <MilestoneChip milestone={m()} />}</Show>
                        <For each={i.labels}>{(l) => <span class="tasklabel">{l}</span>}</For>
                      </div>
                    </Show>
                    <footer>
                      <TypeIcon type={i.type} />
                      <span class="key">{i.key}</span>
                      <span class="spacer" />
                      <Show when={lane().key === "*" && i.trackId ? db.tracks[i.trackId] : undefined}>{(t) => <span class="muted small ellipsis">{t().name}</span>}</Show>
                      <PriorityIcon priority={i.priority} />
                    </footer>
                  </div>
                )}
              </For>
            </div>
          </div>
        )}
      </For>
    </div>
  );
  return (
    <div class="boardwrap">
      <div class="boardbar">
        <FilterBar items={projectIssues(props.project.id)} filter={filter()} onChange={(f) => setProjectFilter(props.project.id, f)} noStatus />
        <GroupBy value={boardGroup()} options={["none", "track", "milestone"]} onChange={setBoardGroup} />
        <Show when={boardGroup() !== "none"}>
          <span class="muted small">Drag a card to another lane to move it to that {boardGroup()}.</span>
        </Show>
      </div>
      <div class={{ board: true, grouped: boardGroup() !== "none" }}>
        <div class="colheads">
          <For each={FLOW}>
            {(s) => (
              <header class={`sh-${s}`}>
                {STATUS_LABEL[s]} <span class="count">{count(s)}</span>
              </header>
            )}
          </For>
        </div>
        <For each={lanes()} keyed={(l) => l.key}>
          {(lane) => (
            <Show when={lane().key !== "*"} fallback={cellCols(lane)}>
              <section class={{ lane: true, droplane: !!drag() && over()?.lane === lane().key }}>
                <button
                  class="lanehead"
                  aria-expanded={folded().has(lane().key) ? "false" : "true"}
                  title="Fold or unfold. Drop a card here to move it to this lane, keeping its status."
                  onClick={() => toggle(lane().key)}
                  onDragOver={(e) => (e.preventDefault(), setBefore(null), over()?.lane !== lane().key && setOver({ s: "ready", lane: lane().key }))}
                  onDrop={(e) => {
                    e.preventDefault();
                    const i = drag() ? db.issues[drag()!] : undefined;
                    if (i) drop(i.status, lane());
                  }}
                >
                  <span class="caret">{folded().has(lane().key) ? "▸" : "▾"}</span>
                  <Show when={db.milestones[lane().key]} fallback={<b class="ellipsis">{lane().name}</b>}>
                    {(m) => <MilestoneHead milestone={m()} />}
                  </Show>
                  <Show when={!db.milestones[lane().key]}>
                    <span class="muted small">{FLOW.filter((s) => s !== "done").reduce((n, s) => n + lane().cells[s].length, 0)} open</span>
                  </Show>
                </button>
                <Show when={!folded().has(lane().key)}>{cellCols(lane)}</Show>
              </section>
            </Show>
          )}
        </For>
      </div>
    </div>
  );
}

/** One milestone, edited in place. */
function MilestoneRow(props: { milestone: Milestone; open: number }) {
  const m = () => props.milestone;
  return (
    <li class="msrow">
      <input
        class="msname"
        aria-label="Milestone name"
        value={m().name}
        onChange={(e) => {
          const v = e.currentTarget.value.trim();
          if (v && v !== m().name) updateMilestone(m().id, { name: v });
          else e.currentTarget.value = m().name;
        }}
      />
      {/* On leaving the field: a date being typed passes through years like 0002. */}
      <input
        type="date"
        id={`date-${m().id}`}
        aria-label={`Date of ${m().name}`}
        value={m().due ?? ""}
        onBlur={(e) => {
          const v = e.currentTarget.value || null;
          if (v !== m().due) updateMilestone(m().id, { due: v });
        }}
      />
      <span class="muted small">
        <Show when={m().state === "open" && m().due}>{(d) => <>{relDay(d(), today())} · </>}</Show>
        <Show when={m().state !== "open" && m().closedAt}>{(at) => <>{m().state === "done" ? "reached" : "dropped"} {relDay(at(), today())} · </>}</Show>
        {props.open} open
      </span>
      <span class="spacer" />
      <select class="small" aria-label={`State of ${m().name}`} value={m().state} onChange={(e) => {
          const state = e.currentTarget.value as Milestone["state"];
          // Until it is closed, and if that is called off, it still is what it was.
          e.currentTarget.value = m().state;
          if (m().state === "open" && state !== "open") closeMilestone(m().id, state);
          else void updateMilestone(m().id, { state });
        }}>
        <option value="open">Open</option>
        <option value="done">Done</option>
        <option value="dropped">Dropped</option>
      </select>
      <textarea
        rows={1}
        class="msdesc"
        aria-label={`What done looks like for ${m().name}`}
        placeholder="What does done look like?"
        maxlength="2000"
        value={m().description}
        onChange={(e) => {
          const v = e.currentTarget.value.trim();
          if (v !== m().description) updateMilestone(m().id, { description: v });
        }}
      />
      <Show when={milestoneArtifacts(m().id).length}>
        <CameOut artifacts={milestoneArtifacts(m().id)} />
      </Show>
    </li>
  );
}

/** The Project tab: badge, brief, rules, idle window, milestones, places, artifacts, sessions, lifecycle. */
function About(props: { project: Project }) {
  const p = () => props.project;
  createEffect(
    () => p().id,
    (id) => void loadSessions(id),
  );
  const milestones = () => Object.values(db.milestones).filter((m) => m.projectId === p().id).sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || byDue(a, b));
  const places = () => Object.values(db.places).filter((x) => x.projectId === p().id);
  const artifacts = () => Object.values(db.artifacts).filter((a) => a.projectId === p().id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const [ms, setMs] = createSignal({ name: "", due: "" });
  const [pl, setPl] = createSignal({ kind: "local" as PlaceKind, location: "", description: "" });
  const [ar, setAr] = createSignal({ name: "", location: "", kind: "build" as (typeof ARTIFACT_KINDS)[number] });
  const [mergeInto, setMergeInto] = createSignal("");
  const [short, setShort] = createSignal<string | null>(null);
  const shortNow = () => short() ?? p().short;
  const shortError = () => badgeError(shortNow(), projects().filter((x) => x.id !== p().id));
  createEffect(
    () => p().id,
    () => void setShort(null),
  );
  const saveShort = (v: string) => {
    setShort(v);
    if (v !== p().short && !badgeError(v, projects().filter((x) => x.id !== p().id))) updateProject(p().id, { short: v });
  };
  const shelve = (stage: "retired" | "abandoned" | "paused") => setOverlay({ kind: "stage", projectId: p().id, stage });
  return (
    <div class="about">
      <section class="box">
        <h2>Badge</h2>
        <p class="muted small">
          Shows wherever the project does. Tasks keep their key ({p().key}-1, {p().key}-2…).
        </p>
        <BadgeEditor
          short={shortNow()}
          color={p().color}
          name={p().name}
          error={shortError()}
          onShort={saveShort}
          onColor={(c) => c !== p().color && updateProject(p().id, { color: c })}
        />
        <h2>Brief</h2>
        <p class="muted small">What it is and why. Every agent session reads this first (MCP checkin).</p>
        <textarea rows={6} value={p().brief} onBlur={(e) => e.currentTarget.value !== p().brief && updateProject(p().id, { brief: e.currentTarget.value })} />
        <h2>Rules</h2>
        <p class="muted small">Standing instructions for agents: “never push tags”, “batch CI runs”.</p>
        <textarea rows={4} value={p().rules} onBlur={(e) => e.currentTarget.value !== p().rules && updateProject(p().id, { rules: e.currentTarget.value })} />
        <label class="field inline">
          <span>Idle window</span>
          <input
            type="number"
            min="1"
            max="365"
            value={p().idleDays}
            onChange={(e) => {
              const n = Number(e.currentTarget.value);
              if (n >= 1 && n <= 365) updateProject(p().id, { idleDays: n });
            }}
          />
          <span class="muted small">days without activity before the standup asks what to do with it</span>
        </label>
        <label class="check">
          <input type="checkbox" checked={p().checkWarnings} onChange={(e) => updateProject(p().id, { checkWarnings: e.currentTarget.checked })} />
          Ask before closing a task whose Done-when checks lack evidence
        </label>
        <label class="check">
          <input type="checkbox" checked={p().notify !== false} onChange={(e) => updateProject(p().id, { notify: e.currentTarget.checked })} />
          Notify me when an agent needs me here (on devices turned on in Settings)
        </label>
      </section>

      <section class="box">
        <h2>Milestones</h2>
        <p class="muted small">Outcomes this project is heading for: a version, a launch. A date is optional.</p>
        <ul class="plain">
          <For each={milestones()} keyed={(m) => m.id}>
            {(m) => <MilestoneRow milestone={m()} open={projectIssues(p().id).filter((i) => i.milestoneId === m().id && isOpen(i.status)).length} />}
          </For>
        </ul>
        <form
          class="inlineform"
          onSubmit={(e) => {
            e.preventDefault();
            if (ms().name.trim()) createMilestone(p().id, ms().name.trim(), ms().due || null).then(() => setMs({ name: "", due: "" }));
          }}
        >
          <input placeholder="Milestone, e.g. 2.0.0" value={ms().name} onInput={(e) => setMs({ ...ms(), name: e.currentTarget.value })} />
          <input type="date" aria-label="Due" value={ms().due} onInput={(e) => setMs({ ...ms(), due: e.currentTarget.value })} />
          <button type="submit" class="ghost">Add</button>
        </form>
      </section>

      <section class="box">
        <h2>Places</h2>
        <p class="muted small">Where the work lives. Agents check in by git remote or local path, so say what each place is for.</p>
        <ul class="plain places">
          <For each={places()}>
            {(x) => (
              <li>
                <span class="kind">{PLACE_LABEL[x.kind]}</span>
                <code class="ellipsis">{x.location}</code>
                <span class="muted small">{x.description}</span>
                <Show when={Object.keys(x.paths).length}>
                  <span class="muted small">
                    {Object.entries(x.paths)
                      .map(([d, path]) => `${d}: ${path}`)
                      .join(" · ")}
                  </span>
                </Show>
                <span class="spacer" />
                <button class="link muted" aria-label="Remove place" onClick={() => deletePlace(x.id)}>
                  ×
                </button>
              </li>
            )}
          </For>
        </ul>
        <form
          class="inlineform"
          onSubmit={(e) => {
            e.preventDefault();
            const v = pl();
            if (v.location.trim()) createPlace({ projectId: p().id, kind: v.kind, location: v.location.trim(), description: v.description.trim() }).then(() => setPl({ ...v, location: "", description: "" }));
          }}
        >
          <select aria-label="Kind" value={pl().kind} onChange={(e) => setPl({ ...pl(), kind: e.currentTarget.value as PlaceKind })}>
            <For each={PLACE_KINDS}>{(k) => <option value={k}>{PLACE_LABEL[k]}</option>}</For>
          </select>
          <input placeholder="~/src/app, github.com/me/app, iCloud Drive/…, s3://…" value={pl().location} onInput={(e) => setPl({ ...pl(), location: e.currentTarget.value })} />
          <input placeholder="What it's for" value={pl().description} onInput={(e) => setPl({ ...pl(), description: e.currentTarget.value })} />
          <button type="submit" class="ghost">Add</button>
        </form>
      </section>

      <section class="box">
        <h2>Artifacts</h2>
        <p class="muted small">Builds, docs, videos, sites: outputs worth finding again. Agents add them with the artifact tool.</p>
        <ul class="plain">
          <For each={artifacts()} keyed={(a) => a.id}>
            {(a) => (
              <li>
                <span class="kind">{a().kind}</span>
                <b class="ellipsis">{a().name}</b>
                <span class="lozenge">{a().status}</span>
                <Show when={/^https?:/.test(a().location)} fallback={<code class="ellipsis">{a().location}</code>}>
                  <a href={a().location} target="_blank" rel="noopener noreferrer" class="ellipsis">
                    {a().location}
                  </a>
                </Show>
                <Show when={a().issueId ? db.issues[a().issueId!] : undefined}>
                  {(i) => (
                    <button class="link small" onClick={() => openIssue(i().id)}>
                      {i().key}
                    </button>
                  )}
                </Show>
                <Show when={milestones().length}>
                  <select class="small" aria-label={`Milestone of ${a().name}`} value={a().milestoneId ?? ""} onChange={(e) => updateArtifact(a().id, { milestoneId: e.currentTarget.value || null })}>
                    <option value="">No milestone</option>
                    <For each={milestones()}>{(m) => <option value={m.id}>{m.name}</option>}</For>
                  </select>
                </Show>
                <Show when={a().expiresAt}>{(x) => <span class="muted small">expires {relDay(x(), today())}</span>}</Show>
                <span class="spacer" />
                <button class="link muted" aria-label="Remove artifact" onClick={() => deleteArtifact(a().id)}>
                  ×
                </button>
              </li>
            )}
          </For>
        </ul>
        <form
          class="inlineform"
          onSubmit={(e) => {
            e.preventDefault();
            const v = ar();
            if (v.name.trim() && v.location.trim()) createArtifact({ projectId: p().id, name: v.name.trim(), location: v.location.trim(), kind: v.kind }).then(() => setAr({ ...v, name: "", location: "" }));
          }}
        >
          <select aria-label="Kind" value={ar().kind} onChange={(e) => setAr({ ...ar(), kind: e.currentTarget.value as never })}>
            <For each={ARTIFACT_KINDS}>{(k) => <option value={k}>{k}</option>}</For>
          </select>
          <input placeholder="Name" value={ar().name} onInput={(e) => setAr({ ...ar(), name: e.currentTarget.value })} />
          <input placeholder="URL or path" value={ar().location} onInput={(e) => setAr({ ...ar(), location: e.currentTarget.value })} />
          <button type="submit" class="ghost">Add</button>
        </form>
      </section>

      <section class="box">
        <h2>Agent sessions</h2>
        <Show when={db.sessions[p().id]?.length} fallback={<p class="muted small">No sessions yet. Connect an agent in Settings, then it checks in here.</p>}>
          <ul class="plain sessions">
            <For each={db.sessions[p().id]}>
              {(s) => (
                <li>
                  <b>{s.agent || "Agent"}</b>
                  <span class="muted small">
                    {s.model} · {s.device}
                    {s.branch ? ` · ${s.branch}` : ""} · {relTime(s.startedAt)}
                    {s.costUsd != null ? ` · $${s.costUsd.toFixed(2)}` : ""}
                    {s.endedAt ? "" : " · running"}
                  </span>
                  <Show when={s.summary}>
                    <p>{s.summary}</p>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>

      <section class="box">
        <h2>Export</h2>
        <p class="muted small">Take this project with you: JSON has everything in it, CSV opens in a spreadsheet.</p>
        <ExportButtons project={p()} />
      </section>

      <section class="box">
        <h2>Archive or abandon</h2>
        <p class="muted small">
          Both keep everything and move the project to the Shelf, where you can revive it. Archive when it's finished;
          abandon when you're letting it go, with a note on why.
        </p>
        <div class="inlineform">
          <button class="ghost" disabled={p().stage === "retired"} onClick={() => shelve("retired")}>
            <Icon name="archive" /> Archive…
          </button>
          <button class="ghost" disabled={p().stage === "abandoned"} onClick={() => shelve("abandoned")}>
            Abandon…
          </button>
          <button class="ghost" disabled={p().stage === "paused"} onClick={() => shelve("paused")}>
            Pause…
          </button>
        </div>
      </section>

      <section class="box danger">
        <h2>Merge or delete</h2>
        <div class="inlineform">
          <select aria-label="Merge into" value={mergeInto()} onChange={(e) => setMergeInto(e.currentTarget.value)}>
            <option value="">Merge into…</option>
            <For each={projects().filter((x) => x.id !== p().id)}>{(x) => <option value={x.id}>{x.name}</option>}</For>
          </select>
          <button class="ghost" disabled={!mergeInto()} onClick={() => confirm(`Move everything in ${p().name} into ${db.projects[mergeInto()]?.name} and delete ${p().name}?`) && mergeProject(p().id, mergeInto())}>
            Merge
          </button>
          <span class="spacer" />
          <button class="ghost dangerbtn" onClick={() => confirm(`Delete ${p().name} and all its tasks? This can't be undone. Archive or abandon keeps it revivable.`) && deleteProject(p().id)}>
            Delete project
          </button>
        </div>
      </section>
    </div>
  );
}

