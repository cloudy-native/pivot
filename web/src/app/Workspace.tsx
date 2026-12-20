import type { JSX } from "@solidjs/web";
import { createSignal, For, lazy, Loading, Match, onSettled, Show, Switch } from "solid-js";
import { canReset } from "../data/backend";
import { CHILD_TYPES } from "../data/hierarchy";
import { PRIORITIES, STATUS_LABEL, STATUSES } from "../data/types";
import { Avatar, Icon, isMac, Kbd, Modal, MOD } from "./bits";
import { isRedoKey, isUndoKey } from "./history";
import { Backlog } from "./Backlog";
import { Board } from "./Board";
import { CommandBar } from "./CommandBar";
import { FilterBar, focusFilter } from "./FilterBar";
import { Import } from "./Import";
import { IssuePanel } from "./IssuePanel";
import { QuickCreate } from "./QuickCreate";
import { Settings } from "./Settings";
import {
  activeSprint,
  cursor,
  db,
  dismissToast,
  load,
  me,
  openId,
  openIssue,
  overlay,
  pending,
  resetDemo,
  selectProject,
  setCursor,
  setOpenId,
  setOverlay,
  setView,
  toast,
  toasts,
  undoLast,
  redoLast,
  updateIssue,
  view,
  waking,
  type Overlay,
} from "./store";
import { navIds } from "./views";
import "./app.css";

const AiPanel = lazy(() => import("../ai/AiPanel"));
const Waking = lazy(() => import("./Waking"));

export interface WorkspaceProps {
  email?: string;
  onSignOut?: () => void;
  security?: () => JSX.Element;
}

export function Workspace(props: WorkspaceProps) {
  const [error, setError] = createSignal<string>();
  onSettled(() => {
    load().catch((e) => setError(String(e)));
    document.title = "LucidRelay";
  });
  useShortcuts();

  return (
    <Show
      when={db.ready}
      fallback={
        <Show when={!error() && waking()} fallback={<div class="boot">{error() ?? "Loading…"}</div>}>
          <Loading fallback={<div class="boot">Waking the database…</div>}>
            <Waking />
          </Loading>
        </Show>
      }
    >
      <div class={{ ws: true, withpanel: !!openId() }}>
        <nav class="side">
          <div class="brand">LucidRelay</div>
          <div class="proj">
            <span class="projicon">{db.project?.key}</span>
            <div class="ellipsis">
              <Show when={db.projects.length > 1} fallback={<b>{db.project?.name}</b>}>
                <select
                  class="projpick"
                  aria-label="Project"
                  value={db.project?.id}
                  onChange={(e) => selectProject(e.currentTarget.value)}
                >
                  <For each={db.projects}>{(p) => <option value={p.id}>{p.name}</option>}</For>
                </select>
              </Show>
              <div class="muted small">Software project</div>
            </div>
          </div>
          <div class="navsep">Planning</div>
          <button class={{ navlink: true, on: view() === "backlog" }} title="Backlog (1 or g l)" onClick={() => setView("backlog")}>
            <Icon name="backlog" /> Backlog
          </button>
          <button class={{ navlink: true, on: view() === "board" }} title="Board (2 or g b)" onClick={() => setView("board")}>
            <Icon name="board" /> Board
          </button>
          <div class="navsep">AI assist</div>
          <button class="navlink aiitem" onClick={() => setOverlay({ kind: "ai", mode: "ask", text: "" })}>
            <Icon name="spark" /> Ask about project
          </button>
          <button class="navlink aiitem" onClick={() => setOverlay({ kind: "ai", mode: "intake", text: "" })}>
            <Icon name="notes" /> Notes to tickets
          </button>
          <span class="spacer" />
          <button class={{ navlink: true, on: view() === "import" }} title="Import from Jira (g i)" onClick={() => setView("import")}>
            <Icon name="import" /> Import from Jira
          </button>
          <button class={{ navlink: true, on: view() === "settings" }} title="Settings (g s)" onClick={() => setView("settings")}>
            <Icon name="settings" /> Settings
          </button>
          <AccountMenu email={props.email} onSignOut={props.onSignOut} security={!!props.security} />
        </nav>

        <main class="main">
          <header class="top">
            <h1>
              {view() === "board"
                ? `${activeSprint()?.name ?? ""} board`
                : view() === "security"
                  ? "Security"
                  : view() === "settings"
                    ? "Settings"
                    : view() === "import"
                      ? "Import from Jira"
                      : "Backlog"}
            </h1>
            <span class="spacer" />
            <span
              class={{ "sync muted small": true, busy: !!(waking() || pending()) }}
              title={
                waking()
                  ? "The database paused after a long idle break; waking takes about 15 seconds, once"
                  : "Changes apply instantly and save in the background"
              }
            >
              {waking() ? "Waking database…" : pending() ? "Saving…" : "Saved"}
            </span>
            <button class="ghost" onClick={() => setOverlay({ kind: "cmdk" })}>
              Search or ask AI… <Kbd>{MOD} K</Kbd>
            </button>
            <button class="ghost iconbtn" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" onClick={() => setOverlay({ kind: "help" })}>
              <Icon name="help" size={18} />
            </button>
            <button onClick={() => setOverlay({ kind: "create" })}>
              Create <Kbd>C</Kbd>
            </button>
          </header>
          <Show when={view() === "backlog" || view() === "board"}>
            <FilterBar />
          </Show>
          <Switch>
            <Match when={view() === "backlog"}>
              <Backlog />
            </Match>
            <Match when={view() === "board"}>
              <Board />
            </Match>
            <Match when={view() === "settings"}>
              <Settings />
            </Match>
            <Match when={view() === "import"}>
              <Import />
            </Match>
            <Match when={view() === "security" && props.security}>
              <div class="secwrap">{props.security!()}</div>
            </Match>
          </Switch>
        </main>

        <Show when={openId()}>{(id) => <IssuePanel id={id()} />}</Show>

        <Show when={overlay()}>{(o) => <Overlays o={o()} hasAuth={!!props.security} />}</Show>

        <div class="toasts" aria-live="polite">
          <For each={toasts()}>
            {(t) => (
              <div class={{ toast: true, err: !!t.error }}>
                <span>{t.text}</span>
                <Show when={t.undo}>
                  <button
                    class="link"
                    onClick={() => {
                      t.undo!();
                      dismissToast(t.id);
                    }}
                  >
                    Undo
                  </button>
                </Show>
                <button class="link muted" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
                  ×
                </button>
              </div>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}

function Overlays(props: { o: Overlay; hasAuth: boolean }) {
  return (
    <Switch>
      <Match when={props.o.kind === "cmdk" && (props.o as Extract<Overlay, { kind: "cmdk" }>)}>
        {(o) => <CommandBar query={o().query} hasAuth={props.hasAuth} />}
      </Match>
      <Match when={props.o.kind === "create" && (props.o as Extract<Overlay, { kind: "create" }>)}>
        {(o) => <QuickCreate sprintId={o().sprintId} parentId={o().parentId} type={o().type} />}
      </Match>
      <Match when={props.o.kind === "help"}>
        <Help />
      </Match>
      <Match when={props.o.kind === "pick" && (props.o as Extract<Overlay, { kind: "pick" }>)}>
        {(o) => <Picker field={o().field} issueId={o().issueId} />}
      </Match>
      <Match when={props.o.kind === "ai" && (props.o as Extract<Overlay, { kind: "ai" }>)}>
        {(o) => (
          <Loading fallback={<div class="backdrop" />}>
            <AiPanel mode={o().mode} text={o().text} />
          </Loading>
        )}
      </Match>
    </Switch>
  );
}

/** Small keyboard picker for a (assignee), s (status), p (priority). */
function Picker(props: { field: "assigneeId" | "status" | "priority" | "sprintId"; issueId: string }) {
  const issue = () => db.issues[props.issueId];
  const options = (): [string | null, string][] => {
    switch (props.field) {
      case "assigneeId":
        return [[null, "Unassigned"], ...Object.values(db.users).map((u) => [u.id, u.name] as [string, string])];
      case "status":
        return STATUSES.map((s) => [s, STATUS_LABEL[s]]);
      case "priority":
        return PRIORITIES.map((p) => [p, p[0].toUpperCase() + p.slice(1)]);
      case "sprintId":
        return [[null, "Backlog"], ...Object.values(db.sprints).filter((s) => s.state !== "closed").map((s) => [s.id, s.name] as [string, string])];
    }
  };
  const [sel, setSel] = createSignal(() => Math.max(0, options().findIndex(([v]) => v === issue()?.[props.field])));
  let el!: HTMLDivElement;
  onSettled(() => el.focus());
  const pick = (v: string | null) => {
    setOverlay(null);
    const i = issue();
    if (!i || i[props.field] === v) return;
    const label = options().find(([x]) => x === v)?.[1];
    updateIssue(i.id, { [props.field]: v }, { undo: `${i.key} → ${label}` });
  };
  return (
    <Modal onClose={() => setOverlay(null)} label="Pick" class="picker">
      <div
        ref={el}
        tabindex="0"
        onKeyDown={(e) => {
          const n = options().length;
          if (e.key === "ArrowDown" || e.key === "j") (e.preventDefault(), setSel((sel() + 1) % n));
          else if (e.key === "ArrowUp" || e.key === "k") (e.preventDefault(), setSel((sel() - 1 + n) % n));
          else if (e.key === "Enter") (e.preventDefault(), pick(options()[sel()][0]));
          else if (/^[1-9]$/.test(e.key) && Number(e.key) <= n) pick(options()[Number(e.key) - 1][0]);
        }}
      >
        <h3>
          {issue()?.key} · {props.field === "assigneeId" ? "Assignee" : props.field === "sprintId" ? "Sprint" : props.field}
        </h3>
        <For each={options()}>
          {([v, label], i) => (
            <button class={{ pickrow: true, on: sel() === i() }} onMouseMove={() => setSel(i())} onClick={() => pick(v)}>
              <Kbd>{i() + 1}</Kbd> {label}
            </button>
          )}
        </For>
      </div>
    </Modal>
  );
}

const SHORTCUTS: [string, string][] = [
  [`${MOD} K`, "Command bar: search, actions, plain-English filters, AI"],
  ["c", "Create issue"],
  ["/", "Filter in plain English"],
  ["j / k", "Next / previous issue"],
  ["⏎ or o", "Open issue"],
  ["esc", "Close panel or dialog"],
  ["i", "Assign to me"],
  ["a", "Assign…"],
  ["s", "Change status…"],
  ["p", "Change priority…"],
  ["m", "Comment"],
  ["e", "Edit summary"],
  ["n", "New child: story in an epic, task or bug in a story"],
  ["u", "Up to parent (task → story → epic)"],
  ["1 / g l", "Backlog"],
  ["2 / g b", "Board"],
  ["g s", "Settings: priorities, work style, persona"],
  ["g i", "Import from Jira (read-only)"],
  [`${MOD} Z`, "Undo"],
  [isMac ? "⇧⌘ Z" : "Ctrl ⇧ Z / Ctrl Y", "Redo"],
  ["?", "This help"],
];

function Help() {
  return (
    <Modal onClose={() => setOverlay(null)} label="Keyboard shortcuts" class="help">
      <h2>Keyboard shortcuts</h2>
      <table>
        <tbody>
          <For each={SHORTCUTS}>
            {([k, d]) => (
              <tr>
                <td>
                  <Kbd>{k}</Kbd>
                </td>
                <td>{d}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <p class="muted small">
        Add <code>?latency=400</code> to the URL to simulate a slow network; edits still apply instantly.
      </p>
    </Modal>
  );
}

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

function useShortcuts() {
  let gAt = 0;
  const onKey = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      setOverlay(overlay()?.kind === "cmdk" ? null : { kind: "cmdk" });
      return;
    }
    if (e.defaultPrevented) return;
    if (typing(e.target)) {
      if (e.key === "Escape") (e.target as HTMLElement).blur();
      return;
    }
    if (isUndoKey(e)) {
      e.preventDefault();
      undoLast();
      return;
    }
    if (isRedoKey(e, isMac)) {
      e.preventDefault();
      redoLast();
      return;
    }
    if (mod || e.altKey) return;
    if (overlay()) {
      if (e.key === "Escape") setOverlay(null);
      return;
    }

    const ids = navIds();
    const cur = cursor();
    const target = openId() ?? cur;
    const step = (d: number) => {
      if (!ids.length) return;
      const i = cur ? ids.indexOf(cur) : -1;
      const next = ids[Math.min(ids.length - 1, Math.max(0, i < 0 ? 0 : i + d))];
      setCursor(next);
      if (openId()) setOpenId(next);
    };
    const pick = (field: "assigneeId" | "status" | "priority" | "sprintId") =>
      target && setOverlay({ kind: "pick", field, issueId: target });

    // Two-key "g" sequences.
    if (Date.now() - gAt < 1000) {
      gAt = 0;
      if (e.key === "b") return setView("board");
      if (e.key === "l") return setView("backlog");
      if (e.key === "s") return setView("settings");
      if (e.key === "i") return setView("import");
    }
    switch (e.key) {
      case "g":
        gAt = Date.now();
        return;
      case "c":
        e.preventDefault();
        return setOverlay({ kind: "create" });
      case "/":
        e.preventDefault();
        return focusFilter();
      case "?":
        return setOverlay({ kind: "help" });
      case "1":
        return setView("backlog");
      case "2":
        return setView("board");
      case "j":
      case "ArrowDown":
        e.preventDefault();
        return step(1);
      case "k":
      case "ArrowUp":
        e.preventDefault();
        return step(-1);
      case "Enter":
      case "o":
        if (cur) openIssue(cur);
        return;
      case "Escape":
        if (openId()) setOpenId(null);
        return;
      case "i":
        if (target) {
          const i = db.issues[target];
          if (i && i.assigneeId !== db.me) updateIssue(target, { assigneeId: db.me }, { undo: `${i.key} assigned to you` });
        }
        return;
      case "a":
        e.preventDefault();
        return pick("assigneeId");
      case "s":
        e.preventDefault();
        return pick("status");
      case "p":
        e.preventDefault();
        return pick("priority");
      case "m":
        e.preventDefault();
        if (target) openIssue(target, "comment");
        return;
      case "e":
        e.preventDefault();
        if (target) openIssue(target, "summary");
        return;
      case "n":
        e.preventDefault();
        if (target) {
          const i = db.issues[target];
          if (i && CHILD_TYPES[i.type].length) openIssue(target, "child");
          else if (i) toast(`A ${i.type} can't have children. Press u for its parent.`);
        }
        return;
      case "u":
        e.preventDefault();
        if (target) {
          const p = db.issues[target]?.parentId;
          if (p && db.issues[p]) openIssue(p);
          else toast("No parent");
        }
        return;
    }
  };
  onSettled(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}

/** Account and rarely used actions, out of the main nav. */
function AccountMenu(props: { email?: string; onSignOut?: () => void; security: boolean }) {
  const [open, setOpen] = createSignal(false);
  let el!: HTMLDivElement;
  onSettled(() => {
    const down = (e: MouseEvent) => !el.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  });
  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <div class="mewrap" ref={el}>
      <Show when={open()}>
        <div class="popover" role="menu">
          <button class="ghost menuitem" role="menuitem" onClick={pick(() => setOverlay({ kind: "help" }))}>
            Keyboard shortcuts <Kbd>?</Kbd>
          </button>
          <Show when={props.security}>
            <button class="ghost menuitem" role="menuitem" onClick={pick(() => setView("security"))}>
              Security
            </button>
          </Show>
          <Show when={canReset()}>
            <button class="ghost menuitem" role="menuitem" onClick={pick(resetDemo)}>
              Reset demo data
            </button>
          </Show>
          <Show when={props.onSignOut}>
            <button class="ghost menuitem" role="menuitem" onClick={pick(() => props.onSignOut?.())}>
              Sign out
            </button>
          </Show>
        </div>
      </Show>
      <button class="me" aria-haspopup="menu" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
        <Avatar user={me()} size={28} />
        <div class="grow ellipsis">
          <div>{me()?.name}</div>
          <div class="muted small ellipsis">{props.email ?? "local demo"}</div>
        </div>
        <Icon name="more" />
      </button>
    </div>
  );
}
