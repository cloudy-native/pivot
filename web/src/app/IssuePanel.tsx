import { createEffect, createSignal, For, Show } from "solid-js";
import { allowedTypes, ancestors, CHILD_TYPES, PARENT_TYPE } from "../data/hierarchy";
import type { Issue, IssuePatch, IssueType } from "../data/types";
import { PRIORITIES, STATUS_LABEL, STATUSES } from "../data/types";
import { Avatar, Icon, Kbd, PriorityIcon, relTime, StatusPill, TypeIcon } from "./bits";
import { ParentOptions } from "./ParentSelect";
import {
  addComment,
  childrenOf,
  createIssue,
  db,
  deleteIssue,
  loadComments,
  openIssue,
  openSprints,
  panelFocus,
  setOpenId,
  setPanelFocus,
  updateIssue,
} from "./store";

export function IssuePanel(props: { id: string }) {
  const issue = () => db.issues[props.id];
  let summaryEl!: HTMLTextAreaElement;
  let commentEl!: HTMLTextAreaElement;
  let childEl: HTMLInputElement | undefined;
  const [comment, setComment] = createSignal("");
  const [menu, setMenu] = createSignal(false);

  createEffect(
    () => (db.comments[props.id] ? null : props.id),
    (id) => {
      if (id) loadComments(id);
    },
  );
  createEffect(
    () => [panelFocus(), props.id] as const,
    ([f]) => {
      if (f === "summary") summaryEl?.focus();
      if (f === "comment") commentEl?.focus();
      if (f === "child") childEl?.focus();
      if (f) setPanelFocus(null);
    },
  );

  const set = (patch: IssuePatch, label?: string) => {
    const i = issue();
    return i ? updateIssue(i.id, patch, { undo: label ?? `Updated ${i.key}` }) : undefined;
  };
  /** Selects: put a rejected choice (wrong hierarchy level) back. */
  const choose = (el: HTMLSelectElement, old: string, patch: IssuePatch, label: string) => {
    if (!set(patch, label)) el.value = old;
  };

  const sel = <K extends keyof Issue>(field: K, label: string, opts: [string, string][], parse = (v: string) => v as Issue[K]) => (
    <label class="field">
      <span>{label}</span>
      <select
        value={String(issue()?.[field] ?? "")}
        onChange={(e) =>
          choose(e.currentTarget, String(issue()?.[field] ?? ""), { [field]: parse(e.currentTarget.value) } as IssuePatch, `${issue()!.key} ${label.toLowerCase()} changed`)
        }
      >
        <For each={opts}>{([v, t]) => <option value={v}>{t}</option>}</For>
      </select>
    </label>
  );

  const submitComment = () => {
    const body = comment().trim();
    if (!body) return;
    addComment(props.id, body);
    setComment("");
  };

  return (
    <Show when={issue()}>
      {(i) => (
        <aside class="panel" aria-label={`${i().key} details`}>
          <header>
            <nav class="crumbs" aria-label="Hierarchy">
              <For each={ancestors(i(), db.issues)}>
                {(a) => (
                  <>
                    <button class="crumb" title={`${a.summary} (u)`} onClick={() => openIssue(a.id)}>
                      <TypeIcon type={a.type} /> <span class="key">{a.key}</span>
                      <span class="ellipsis">{a.summary}</span>
                    </button>
                    <span class="muted">›</span>
                  </>
                )}
              </For>
              <TypeIcon type={i().type} />
              <span class="key">{i().key}</span>
            </nav>
            <span class="menu" onFocusOut={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setMenu(false)}>
              <button class="ghost iconbtn" aria-label="More actions" aria-haspopup="menu" aria-expanded={menu() ? "true" : "false"} onClick={() => setMenu(!menu())}>
                <Icon name="more" size={18} />
              </button>
              <Show when={menu()}>
                <div class="popover" role="menu" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setMenu(false))}>
                  <button
                    class="ghost menuitem"
                    role="menuitem"
                    onClick={() => {
                      setMenu(false);
                      navigator.clipboard?.writeText(i().key);
                    }}
                  >
                    Copy key <span class="muted">{i().key}</span>
                  </button>
                  <button
                    class="ghost menuitem danger"
                    role="menuitem"
                    onClick={() => {
                      setMenu(false);
                      deleteIssue(i().id);
                    }}
                  >
                    Delete issue
                  </button>
                </div>
              </Show>
            </span>
            <button class="ghost iconbtn" title="Close (Esc)" aria-label="Close" onClick={() => setOpenId(null)}>
              <Icon name="close" size={18} />
            </button>
          </header>
          <textarea
            ref={summaryEl}
            class="title"
            rows={1}
            value={i().summary}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
              if (e.key === "Escape") {
                e.currentTarget.value = i().summary;
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim();
              if (v && v !== i().summary) set({ summary: v }, `Renamed ${i().key}`);
            }}
          />
          <Show when={i().external}>
            {(x) => (
              <p class="muted small external">
                Imported from Jira{" "}
                <a href={x().url} target="_blank" rel="noopener noreferrer">
                  {x().key} ↗
                </a>
                <Show when={x().attachments > 0}>
                  {" "}· {x().attachments} attachment{x().attachments === 1 ? "" : "s"} not imported (open in Jira)
                </Show>
              </p>
            )}
          </Show>
          <div class="statusrow">
            <select
              class={`st-${i().status}`}
              aria-label="Status"
              value={i().status}
              onChange={(e) => choose(e.currentTarget, i().status, { status: e.currentTarget.value as Issue["status"] }, `${i().key} status changed`)}
            >
              <For each={STATUSES}>{(s) => <option value={s}>{STATUS_LABEL[s]}</option>}</For>
            </select>
            <Show when={i().assigneeId !== db.me}>
              <button class="link" onClick={() => set({ assigneeId: db.me }, `Assigned ${i().key} to you`)}>
                Assign to me
              </button>
            </Show>
          </div>
          <div class="fields">
            {sel("assigneeId", "Assignee", [["", "Unassigned"], ...Object.values(db.users).map((u) => [u.id, u.name] as [string, string])], (v) => v || null)}
            {sel("priority", "Priority", PRIORITIES.map((p) => [p, p[0].toUpperCase() + p.slice(1)]))}
            {sel("type", "Type", allowedTypes(i(), db.issues).map((t) => [t, t[0].toUpperCase() + t.slice(1)]))}
            <Show when={PARENT_TYPE[i().type]}>
              {(want) => (
                <label class="field">
                  <span>Parent {want()}</span>
                  <select
                    value={i().parentId ?? ""}
                    onChange={(e) => choose(e.currentTarget, i().parentId ?? "", { parentId: e.currentTarget.value || null }, `${i().key} parent changed`)}
                  >
                    <option value="">None</option>
                    <ParentOptions want={want()} />
                  </select>
                </label>
              )}
            </Show>
            <Show when={i().type !== "epic"}>
              {sel("sprintId", "Sprint", [["", "Backlog"], ...openSprints().map((s) => [s.id, s.name] as [string, string])], (v) => v || null)}
              <label class="field">
                <span>Story points</span>
                <input
                  type="number"
                  min="0"
                  value={i().points ?? ""}
                  onChange={(e) => {
                    const v = e.currentTarget.value;
                    set({ points: v === "" ? null : Number(v) }, `${i().key} points changed`);
                  }}
                />
              </label>
            </Show>
            <label class="field">
              <span>Labels</span>
              <input
                value={i().labels.join(", ")}
                placeholder="comma, separated"
                onChange={(e) =>
                  set(
                    { labels: e.currentTarget.value.split(",").map((s) => s.trim()).filter(Boolean) },
                    `${i().key} labels changed`,
                  )
                }
              />
            </label>
          </div>
          <label class="field block">
            <span>Description</span>
            <textarea
              rows={6}
              value={i().description}
              placeholder="Add a description…"
              onBlur={(e) => {
                const v = e.currentTarget.value;
                if (v !== i().description) set({ description: v }, `${i().key} description edited`);
              }}
            />
          </label>
          <Show when={CHILD_TYPES[i().type].length}>
            <Children issue={i()} ref={(el) => (childEl = el)} />
          </Show>
          <h3>Activity</h3>
          <ul class="comments">
            <For each={db.comments[props.id] ?? []}>
              {(c) => (
                <li>
                  <Avatar user={db.users[c.authorId]} size={24} />
                  <div>
                    <b>{db.users[c.authorId]?.name}</b> <span class="muted">{relTime(c.createdAt)}</span>
                    <p>{c.body}</p>
                  </div>
                </li>
              )}
            </For>
          </ul>
          <textarea
            ref={commentEl}
            rows={2}
            placeholder="Add a comment… (⏎ to save, ⇧⏎ newline)"
            value={comment()}
            onInput={(e) => setComment(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submitComment();
              }
              if (e.key === "Escape") e.currentTarget.blur();
            }}
          />
          <p class="muted small">
            Created {relTime(i().createdAt)} by {db.users[i().reporterId]?.name} · Updated {relTime(i().updatedAt)}
          </p>
        </aside>
      )}
    </Show>
  );
}

/**
 * Child list with an inline add row: stories in an epic, tasks and bugs in a
 * story. ⏎ adds and keeps focus, so a breakdown is type, ⏎, type, ⏎.
 * "bug: …" / "task: …" picks the type.
 */
function Children(props: { issue: Issue; ref: (el: HTMLInputElement) => void }) {
  const kids = () => childrenOf(props.issue.id);
  const types = () => CHILD_TYPES[props.issue.type];
  const [type, setType] = createSignal<IssueType>(() => types()[0]);
  const [text, setText] = createSignal("");
  const done = () => kids().filter((k) => k.status === "done").length;
  const add = () => {
    let summary = text().trim();
    let t = type();
    const m = summary.match(/^(story|task|bug):\s*/i);
    if (m && types().includes(m[1].toLowerCase() as IssueType)) {
      t = m[1].toLowerCase() as IssueType;
      summary = summary.slice(m[0].length);
    }
    if (!summary) return;
    const parent = props.issue;
    const last = kids().at(-1);
    const created = createIssue({
      summary,
      type: t,
      parentId: parent.id,
      // Children start where the parent is planned; ranks follow the last child.
      sprintId: parent.type === "story" && parent.sprintId && db.sprints[parent.sprintId]?.state !== "closed" ? parent.sprintId : null,
      priority: parent.priority,
      status: "todo",
      rank: last ? last.rank + 1 : parent.rank + 1,
    });
    if (created) setText("");
  };
  return (
    <section class="children">
      <h3>
        {props.issue.type === "epic" ? "Stories" : "Tasks and bugs"}{" "}
        <span class="muted small">
          {done()}/{kids().length} done
        </span>
      </h3>
      <ul>
        <For each={kids()}>
          {(k) => (
            <li class="child" onClick={() => openIssue(k.id)}>
              <TypeIcon type={k.type} />
              <span class="key">{k.key}</span>
              <span class="ellipsis grow">{k.summary}</span>
              <StatusPill status={k.status} />
              <PriorityIcon priority={k.priority} />
              <Avatar user={k.assigneeId ? db.users[k.assigneeId] : undefined} />
            </li>
          )}
        </For>
      </ul>
      <div class="addchild">
        <Show when={types().length > 1}>
          <select value={type()} onChange={(e) => setType(e.currentTarget.value as IssueType)} aria-label="Child type">
            <For each={types()}>{(t) => <option value={t}>{t[0].toUpperCase() + t.slice(1)}</option>}</For>
          </select>
        </Show>
        <input
          ref={props.ref}
          value={text()}
          placeholder={`Add a ${types().join(" or ")}… ⏎`}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.preventDefault(), add());
            if (e.key === "Escape") e.currentTarget.blur();
          }}
        />
        <Kbd>n</Kbd>
      </div>
    </section>
  );
}
