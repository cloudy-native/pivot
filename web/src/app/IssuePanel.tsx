import { createEffect, createSignal, For, Show } from "solid-js";
import type { Issue, IssuePatch } from "../data/types";
import { PRIORITIES, STATUS_LABEL, STATUSES, TYPES } from "../data/types";
import { Avatar, relTime, TypeIcon } from "./bits";
import {
  addComment,
  db,
  deleteIssue,
  epics,
  loadComments,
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
  const [comment, setComment] = createSignal("");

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
      if (f) setPanelFocus(null);
    },
  );

  const set = (patch: IssuePatch, label?: string) => {
    const i = issue();
    if (i) updateIssue(i.id, patch, { undo: label ?? `Updated ${i.key}` });
  };

  const sel = <K extends keyof Issue>(field: K, label: string, opts: [string, string][], parse = (v: string) => v as Issue[K]) => (
    <label class="field">
      <span>{label}</span>
      <select
        value={String(issue()?.[field] ?? "")}
        onChange={(e) => set({ [field]: parse(e.currentTarget.value) } as IssuePatch, `${issue()!.key} ${label.toLowerCase()} changed`)}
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
            <TypeIcon type={i().type} />
            <span class="key">{i().key}</span>
            <span class="spacer" />
            <button class="ghost" title="Delete" onClick={() => deleteIssue(i().id)}>
              Delete
            </button>
            <button class="ghost" title="Close (Esc)" onClick={() => setOpenId(null)}>
              ✕
            </button>
          </header>
          <textarea
            ref={summaryEl}
            class="title"
            rows={2}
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
          <div class="fields">
            {sel("status", "Status", STATUSES.map((s) => [s, STATUS_LABEL[s]]))}
            {sel("assigneeId", "Assignee", [["", "Unassigned"], ...Object.values(db.users).map((u) => [u.id, u.name] as [string, string])], (v) => v || null)}
            {sel("priority", "Priority", PRIORITIES.map((p) => [p, p[0].toUpperCase() + p.slice(1)]))}
            {sel("type", "Type", TYPES.map((t) => [t, t[0].toUpperCase() + t.slice(1)]))}
            <Show when={i().type !== "epic"}>
              {sel("epicId", "Epic", [["", "None"], ...epics().map((e) => [e.id, e.summary] as [string, string])], (v) => v || null)}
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
          <h3>Comments</h3>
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
