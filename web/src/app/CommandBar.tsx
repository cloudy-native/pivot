import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { canReset } from "../data/backend";
import { CHILD_TYPES } from "../data/hierarchy";
import type { IssuePatch } from "../data/types";
import { PRIORITIES, STATUS_LABEL, STATUSES } from "../data/types";
import { isMac, MOD, TypeIcon } from "./bits";
import { chipLabel, parseQuery } from "./filters";
import { boardGroup, setBoardGroup } from "./views";
import {
  chips,
  cursor,
  db,
  deleteIssue,
  openId,
  openIssue,
  openSprints,
  resetDemo,
  selectProject,
  setChips,
  setOverlay,
  setView,
  undoLast,
  redoLast,
  updateIssue,
} from "./store";

interface Cmd {
  id: string;
  group: "Filter" | "Issues" | "This issue" | "Actions" | "Navigate" | "AI";
  label: string;
  hint?: string;
  icon?: () => unknown;
  run: () => void;
  score: number;
}

const QUESTION = /\?\s*$|^(how|what|why|who|when|which|is|are|does|do|can|should|summari[sz]e|ask)\b/i;

/** ⌘K: one box for navigation, actions, plain-English filters and AI. */
export function CommandBar(props: { query?: string; hasAuth: boolean }) {
  const [q, setQ] = createSignal(() => props.query ?? "");
  const [sel, setSel] = createSignal(0);
  let input!: HTMLInputElement;
  let list!: HTMLUListElement;
  onSettled(() => {
    input.focus();
    input.select();
  });

  const close = () => setOverlay(null);
  const ctxId = () => openId() ?? cursor();

  const items = createMemo<Cmd[]>(() => {
    const query = q().trim();
    const lq = query.toLowerCase();
    const words = lq.split(/\s+/).filter(Boolean);
    const out: Cmd[] = [];
    const push = (c: Omit<Cmd, "score"> & { score?: number }) => {
      if (c.score !== undefined) return out.push(c as Cmd);
      if (!words.length) return out.push({ ...c, score: 1 });
      const hay = `${c.label} ${c.hint ?? ""} ${c.group}`.toLowerCase();
      if (words.every((w) => hay.includes(w))) out.push({ ...c, score: 10 - hay.indexOf(words[0]) / 50 });
    };

    // Context actions on the highlighted / open issue.
    const ctx = ctxId() ? db.issues[ctxId()!] : undefined;
    if (ctx) {
      const set = (patch: IssuePatch, what: string) => () => updateIssue(ctx.id, patch, { undo: `${ctx.key} ${what}` });
      push({ id: "me", group: "This issue", label: `Assign ${ctx.key} to me`, hint: "i", run: set({ assigneeId: db.me }, "assigned to you") });
      for (const u of Object.values(db.users))
        if (u.id !== db.me)
          push({ id: `as-${u.id}`, group: "This issue", label: `Assign ${ctx.key} to ${u.name}`, run: set({ assigneeId: u.id }, `assigned to ${u.name}`) });
      push({ id: "unas", group: "This issue", label: `Unassign ${ctx.key}`, run: set({ assigneeId: null }, "unassigned") });
      for (const s of STATUSES)
        if (s !== ctx.status)
          push({ id: `st-${s}`, group: "This issue", label: `Move ${ctx.key} to ${STATUS_LABEL[s]}`, hint: "status", run: set({ status: s }, `→ ${STATUS_LABEL[s]}`) });
      for (const p of PRIORITIES)
        if (p !== ctx.priority)
          push({ id: `pr-${p}`, group: "This issue", label: `Set ${ctx.key} priority ${p}`, run: set({ priority: p }, `priority ${p}`) });
      for (const s of openSprints())
        if (s.id !== ctx.sprintId)
          push({ id: `sp-${s.id}`, group: "This issue", label: `Move ${ctx.key} to ${s.name}`, hint: "sprint", run: set({ sprintId: s.id }, `→ ${s.name}`) });
      if (ctx.sprintId) push({ id: "sp-none", group: "This issue", label: `Move ${ctx.key} to Backlog`, hint: "sprint", run: set({ sprintId: null }, "→ Backlog") });
      const parent = ctx.parentId ? db.issues[ctx.parentId] : undefined;
      if (parent) push({ id: "up", group: "This issue", label: `Go to parent ${parent.key} ${parent.summary}`, hint: "u", run: () => openIssue(parent.id) });
      if (CHILD_TYPES[ctx.type].length)
        push({ id: "child", group: "This issue", label: `Add ${CHILD_TYPES[ctx.type].join(" or ")} to ${ctx.key}`, hint: "n", run: () => openIssue(ctx.id, "child") });
      push({ id: "cm", group: "This issue", label: `Comment on ${ctx.key}`, hint: "m", run: () => openIssue(ctx.id, "comment") });
      push({ id: "del", group: "This issue", label: `Delete ${ctx.key}`, run: () => deleteIssue(ctx.id) });
    }

    push({ id: "new", group: "Actions", label: "Create issue", hint: "c", run: () => setOverlay({ kind: "create" }) });
    push({ id: "undo", group: "Actions", label: "Undo last change", hint: `${MOD} Z`, run: undoLast });
    push({ id: "redo", group: "Actions", label: "Redo last undone change", hint: isMac ? "⇧⌘ Z" : "Ctrl ⇧ Z", run: redoLast });
    if (chips().length) push({ id: "clr", group: "Actions", label: "Clear filters", run: () => setChips([]) });
    if (canReset()) push({ id: "reset", group: "Actions", label: "Reset demo data", run: resetDemo });
    push({ id: "help", group: "Actions", label: "Keyboard shortcuts", hint: "?", run: () => setOverlay({ kind: "help" }) });
    push({ id: "gb", group: "Navigate", label: "Go to Backlog", hint: "1 / g l", run: () => setView("backlog") });
    push({ id: "gbd", group: "Navigate", label: "Go to Board", hint: "2 / g b", run: () => setView("board") });
    push({
      id: "grp",
      group: "Actions",
      label: boardGroup() === "epic" ? "Board: no grouping" : "Board: group by epic",
      hint: "swimlanes",
      run: () => (setBoardGroup(boardGroup() === "epic" ? "none" : "epic"), setView("board")),
    });
    push({ id: "imp", group: "Navigate", label: "Import from Jira (read-only)", hint: "g i", run: () => setView("import") });
    for (const p of db.projects)
      if (p.id !== db.project?.id)
        push({ id: `proj-${p.id}`, group: "Navigate", label: `Switch to project ${p.name} (${p.key})`, run: () => selectProject(p.id) });
    push({ id: "set", group: "Navigate", label: "Open settings: priorities, work style, persona", hint: "g s", run: () => setView("settings") });
    if (props.hasAuth) push({ id: "sec", group: "Navigate", label: "Security settings", run: () => setView("security") });

    if (words.length) {
      // Issues by key or text.
      const keyish = /^[a-z]+-?\d+$/i.test(query) || /^\d+$/.test(query);
      const num = query.replace(/\D/g, "");
      let found = 0;
      for (const i of Object.values(db.issues)) {
        if (found >= 8) break;
        const exact = keyish && i.key.split("-")[1] === num;
        const hay = `${i.key} ${i.summary}`.toLowerCase();
        if (exact || words.every((w) => hay.includes(w))) {
          found++;
          out.push({
            id: `i-${i.id}`,
            group: "Issues",
            label: i.summary,
            hint: i.key,
            icon: () => <TypeIcon type={i.type} />,
            run: () => openIssue(i.id),
            score: exact ? 100 : 8,
          });
        }
      }
      // Plain English → filter chips.
      const parsed = parseQuery(query, db);
      if (parsed.some((c) => c.field !== "text") && !QUESTION.test(query)) {
        out.push({
          id: "filter",
          group: "Filter",
          label: parsed.map((c) => chipLabel(c, db)).join(" · "),
          hint: "apply as filter",
          run: () => setChips(parsed),
          score: 50,
        });
      }
      const isQ = QUESTION.test(query);
      out.push({
        id: "ask",
        group: "AI",
        label: `Ask: “${query}”`,
        hint: "cited answer",
        run: () => setOverlay({ kind: "ai", mode: "ask", text: query }),
        score: isQ ? 60 : 2,
      });
      out.push({
        id: "intake",
        group: "AI",
        label: `Turn into tickets: “${query.length > 50 ? query.slice(0, 50) + "…" : query}”`,
        hint: "proposes issues",
        run: () => setOverlay({ kind: "ai", mode: "intake", text: query }),
        score: query.length > 60 ? 55 : 1,
      });
    }
    push({ id: "ask0", group: "AI", label: "Ask about this project…", hint: "cited answer", run: () => setOverlay({ kind: "ai", mode: "ask", text: "" }) });
    push({ id: "intake0", group: "AI", label: "Turn notes into tickets…", hint: "paste anything", run: () => setOverlay({ kind: "ai", mode: "intake", text: "" }) });
    return out.sort((a, b) => b.score - a.score).slice(0, 40);
  });

  const run = (c?: Cmd) => {
    if (!c) return;
    close();
    c.run();
  };

  const move = (d: number) => {
    const n = items().length;
    if (!n) return;
    const next = (sel() + d + n) % n;
    setSel(next);
    (list.children[next] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div class="backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="modal cmdk" role="dialog" aria-label="Command bar">
        <input
          ref={input}
          value={q()}
          placeholder="Search, run a command, filter in plain English, or ask a question…"
          onInput={(e) => {
            setQ(e.currentTarget.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) (e.preventDefault(), move(1));
            else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) (e.preventDefault(), move(-1));
            else if (e.key === "Enter") (e.preventDefault(), run(items()[sel()]));
            else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), close());
          }}
        />
        <ul ref={list} class="cmdlist" role="listbox">
          <For each={items()}>
            {(c, idx) => (
              <li
                role="option"
                aria-selected={sel() === idx() ? "true" : "false"}
                class={{ on: sel() === idx() }}
                onMouseMove={() => setSel(idx())}
                onClick={() => run(c)}
              >
                <Show when={idx() === 0 || items()[idx() - 1]?.group !== c.group}>
                  <div class="grp">{c.group}</div>
                </Show>
                <div class="item">
                  <span class="ico">{c.icon?.() as never}</span>
                  <span class="ellipsis">{c.label}</span>
                  <span class="spacer" />
                  <span class="muted small">{c.hint}</span>
                </div>
              </li>
            )}
          </For>
        </ul>
        <footer class="muted small">
          ↑↓ select · ⏎ run · esc close · try “my open bugs in this sprint” or “what's at risk?”
        </footer>
      </div>
    </div>
  );
}
