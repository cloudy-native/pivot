import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { canReset } from "../data/backend";
import { groupCommands } from "../data/rules";
import type { IssuePatch } from "../data/types";
import { PRIORITIES, STAGE_LABEL, STAGES, STATUS_LABEL, STATUSES } from "../data/types";
import { DOCS_URL } from "../links";
import { holdFocus } from "./focus";
import { isMac, MOD, TypeIcon } from "./bits";
import {
  current,
  cursor,
  db,
  deleteIssue,
  go,
  inToday,
  openId,
  openIssue,
  openProject,
  planToggle,
  navOpen,
  projects,
  setNavOpen,
  refresh,
  refreshNow,
  resetDemo,
  addDemo,
  setOverlay,
  undoLast,
  redoLast,
  updateIssue,
} from "./store";
import { confirmRemoveDemo } from "./DemoProjects";
import { runExport } from "./Export";

interface Cmd {
  id: string;
  group: "Tasks" | "Projects" | "This task" | "This project" | "Actions" | "Navigate";
  label: string;
  hint?: string;
  icon?: () => unknown;
  run: () => void;
  score: number;
}

/** ⌘K: one box for tasks, projects, actions and navigation. */
export function CommandBar(props: { query?: string; hasAuth: boolean }) {
  const [q, setQ] = createSignal(() => props.query ?? "");
  const [sel, setSel] = createSignal(0);
  let input!: HTMLInputElement;
  let list!: HTMLUListElement;
  let box!: HTMLDivElement;
  holdFocus(() => box);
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

    const ctx = ctxId() ? db.issues[ctxId()!] : undefined;
    if (ctx) {
      const set = (patch: IssuePatch, what: string) => () => updateIssue(ctx.id, patch, { undo: `${ctx.key} ${what}` });
      for (const s of STATUSES)
        if (s !== ctx.status)
          push({ id: `st-${s}`, group: "This task", label: `Move ${ctx.key} to ${STATUS_LABEL[s]}`, hint: "status", run: set({ status: s }, `→ ${STATUS_LABEL[s]}`) });
      for (const p of PRIORITIES)
        if (p !== ctx.priority)
          push({ id: `pr-${p}`, group: "This task", label: `Set ${ctx.key} priority ${p}`, run: set({ priority: p }, `priority ${p}`) });
      push({ id: "today", group: "This task", label: inToday(ctx.id) ? `Take ${ctx.key} off Today` : `Add ${ctx.key} to Today`, hint: "t", run: () => planToggle(ctx.id) });
      push({ id: "cm", group: "This task", label: `Add a note to ${ctx.key}`, hint: "m", run: () => openIssue(ctx.id, "comment") });
      push({ id: "del", group: "This task", label: `Delete ${ctx.key}`, run: () => deleteIssue(ctx.id) });
    }
    const cp = current();
    if (cp)
      for (const st of STAGES)
        if (st !== cp.stage)
          push({ id: `sg-${st}`, group: "This project", label: `Move ${cp.name} to ${STAGE_LABEL[st]}`, hint: "stage", run: () => setOverlay({ kind: "stage", projectId: cp.id, stage: st }) });

    push({ id: "new", group: "Actions", label: "New task", hint: "c", run: () => setOverlay({ kind: "create", projectId: cp?.id }) });
    push({ id: "newp", group: "Actions", label: "New project", hint: "shift p", run: () => setOverlay({ kind: "newProject", stage: "exploring" }) });
    push({ id: "idea", group: "Actions", label: "Capture an idea (Spark project)", run: () => setOverlay({ kind: "newProject", stage: "spark" }) });
    push({ id: "undo", group: "Actions", label: "Undo last change", hint: `${MOD} Z`, run: undoLast });
    push({ id: "redo", group: "Actions", label: "Redo last undone change", hint: isMac ? "⇧⌘ Z" : "Ctrl ⇧ Z", run: redoLast });
    push({ id: "refresh", group: "Actions", label: "Refresh", hint: "reload", run: () => void refreshNow() });
    if (!projects().length) push({ id: "demo", group: "Actions", label: "Add demo projects", run: addDemo });
    if (projects().some((p) => p.demo)) push({ id: "undemo", group: "Actions", label: "Remove demo projects", run: confirmRemoveDemo });
    if (canReset()) push({ id: "reset", group: "Actions", label: "Reset demo data", run: resetDemo });
    push({ id: "help", group: "Actions", label: "Keyboard shortcuts", hint: "?", run: () => setOverlay({ kind: "help" }) });
    push({ id: "gh", group: "Navigate", label: "Go Home: Today, Needs you, projects", hint: "g h", run: () => go({ view: "home" }) });
    push({ id: "gt", group: "Navigate", label: "Go to Tasks: every project, by status, priority, milestone or label", hint: "g t", run: () => go({ view: "tasks" }) });
    push({ id: "gi", group: "Navigate", label: "Go to Ideas", hint: "g i", run: () => go({ view: "ideas" }) });
    push({ id: "gs", group: "Navigate", label: "Go to the Shelf: paused, abandoned, retired", hint: "g s", run: () => go({ view: "shelf" }) });
    push({ id: "gy", group: "Navigate", label: "Go to History: what changed and who did it", hint: "g y", run: () => go({ view: "history" }) });
    push({ id: "gc", group: "Navigate", label: "Go to Cost: what agent sessions cost, by project and week", run: () => go({ view: "cost" }) });
    if (cp) push({ id: "ph", group: "This project", label: `History of ${cp.name}`, run: () => openProject(cp.id, "history") });
    push({ id: "exp", group: "Actions", label: cp ? `Export ${cp.name} (JSON)` : "Export everything (JSON)", run: () => void runExport("json", cp) });
    push({ id: "imp", group: "Navigate", label: "Import from Jira, GitHub or Linear (read-only)", hint: "g j", run: () => go({ view: "import" }) });
    push({ id: "set", group: "Navigate", label: "Settings: theme (light, dark), time zone, agent tokens (MCP), work style", hint: "g ,", run: () => go({ view: "settings" }) });
    push({ id: "docs", group: "Navigate", label: "Docs: the model, stages, connecting an agent (new tab)", run: () => window.open(DOCS_URL, "_blank", "noopener") });
    push({ id: "side", group: "Navigate", label: "Open or close the sidebar", hint: "[", run: () => setNavOpen(!navOpen()) });
    if (props.hasAuth) push({ id: "sec", group: "Navigate", label: "Security settings", run: () => go({ view: "security" }) });
    for (const p of projects())
      push({ id: `p-${p.id}`, group: "Projects", label: p.name, hint: `${p.short} · ${p.key} · ${STAGE_LABEL[p.stage]}`, run: () => openProject(p.id) });

    if (words.length) {
      const keyish = /^[a-z]+-\d+$/i.test(query);
      let found = 0;
      for (const i of Object.values(db.issues)) {
        if (found >= 10) break;
        // An earlier key (a re-keyed import's DIN-12) finds the task too.
        const was = keyish ? i.aliases?.find((a) => a.toLowerCase() === lq) : undefined;
        const exact = keyish && (i.key.toLowerCase() === lq || !!was);
        const hay = `${i.key} ${i.summary} ${i.labels.join(" ")}`.toLowerCase();
        if (exact || words.every((w) => hay.includes(w))) {
          found++;
          out.push({
            id: `i-${i.id}`,
            group: "Tasks",
            label: i.summary,
            hint: `${i.key}${was ? ` (was ${was})` : ""} · ${STATUS_LABEL[i.status]}`,
            icon: () => <TypeIcon type={i.type} />,
            run: () => openIssue(i.id),
            score: exact ? 100 : 8,
          });
        }
      }
    }
    return groupCommands(out, query).slice(0, 40);
  });

  /** A key this tab doesn't have: an agent may have just made it. */
  const unknownKey = createMemo(() => {
    const k = q().trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]*-\d+$/.test(k)) return null;
    return Object.values(db.issues).some((i) => i.key === k || i.aliases?.includes(k)) ? null : k;
  });
  const [looking, setLooking] = createSignal(false);
  createEffect(unknownKey, (k) => {
    if (!k) return void setLooking(false);
    setLooking(true);
    // Not while the number is still being typed.
    const t = setTimeout(() => refresh().then(() => setLooking(false)), 300);
    return () => clearTimeout(t);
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
      <div ref={box} class="modal cmdk" role="dialog" aria-modal="true" tabindex="-1" aria-label="Command bar">
        <input
          ref={input}
          value={q()}
          placeholder="Find a task or project, or run a command…"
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
          <Show when={unknownKey()}>{(k) => <span class="found">{looking() ? `Looking for ${k()}…` : `No task ${k()}.`} </span>}</Show>
          <span class="keys">↑↓ select · ⏎ run · esc close · try a key like TIDE-3, or “pause”</span>
        </footer>
      </div>
    </div>
  );
}
