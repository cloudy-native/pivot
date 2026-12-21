import type { JSX } from "@solidjs/web";
import { createSignal, For, lazy, Loading, Match, onSettled, Show, Switch } from "solid-js";
import { canReset } from "../data/backend";
import { PRIORITIES, STATUS_LABEL, STATUSES } from "../data/types";
import { Avatar, Icon, isMac, Kbd, Modal, MOD } from "./bits";
import { isRedoKey, isUndoKey } from "./history";
import { CommandBar } from "./CommandBar";
import { Home, ProjectShelf } from "./Home";
import { Import } from "./Import";
import { IssuePanel } from "./IssuePanel";
import { ProjectView } from "./ProjectView";
import { DoneWarning, NewProject, QuickCreate, StageDialog } from "./QuickCreate";
import { Settings } from "./Settings";
import {
  current,
  cursor,
  db,
  dismissToast,
  go,
  home,
  load,
  me,
  openId,
  openIssue,
  openProject,
  overlay,
  pending,
  planToggle,
  projects,
  resetDemo,
  route,
  setCursor,
  setOpenId,
  setOverlay,
  toasts,
  undoLast,
  redoLast,
  updateIssue,
  waking,
  type Overlay,
} from "./store";
import "./app.css";
import "./pivot.css";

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
    document.title = "Pivot";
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
          <div class="brand">Pivot</div>
          <button class={{ navlink: true, on: route().view === "home" }} title="Home (g h)" onClick={() => go({ view: "home" })}>
            <Icon name="home" /> Home
            <Show when={db.plan?.items.length}>
              <span class="navcount">{db.plan!.items.filter((x) => x.status !== "done" && x.status !== "dropped").length}</span>
            </Show>
          </button>
          <button class={{ navlink: true, on: route().view === "ideas" }} title="Ideas (g i)" onClick={() => go({ view: "ideas" })}>
            <Icon name="bulb" /> Ideas
            <span class="navcount">{projects().filter((p) => p.stage === "spark").length}</span>
          </button>
          <button class={{ navlink: true, on: route().view === "shelf" }} title="Shelf (g s)" onClick={() => go({ view: "shelf" })}>
            <Icon name="shelf" /> Shelf
          </button>
          <div class="navsep">Projects</div>
          <div class="navprojects">
            <For each={home().alive}>
              {(a) => (
                <button
                  class={{ navlink: true, on: current()?.id === a.project.id }}
                  title={a.stale ? `Idle ${a.idle} days` : a.project.name}
                  onClick={() => openProject(a.project.id)}
                >
                  <span class="projicon xs">{a.project.key.slice(0, 2)}</span>
                  <span class="ellipsis">{a.project.name}</span>
                  <Show when={a.stale}>
                    <span class="staledot" aria-label="Idle past its window" />
                  </Show>
                </button>
              )}
            </For>
          </div>
          <button class="navlink muted" onClick={() => setOverlay({ kind: "newProject", stage: "exploring" })}>
            <Icon name="plus" /> New project
          </button>
          <span class="spacer" />
          <button class={{ navlink: true, on: route().view === "import" }} title="Import from Jira (g j)" onClick={() => go({ view: "import" })}>
            <Icon name="import" /> Import from Jira
          </button>
          <button class={{ navlink: true, on: route().view === "settings" }} title="Settings and agents (g ,)" onClick={() => go({ view: "settings" })}>
            <Icon name="settings" /> Settings
          </button>
          <AccountMenu email={props.email} onSignOut={props.onSignOut} security={!!props.security} />
        </nav>

        <main class="main">
          <header class="top">
            <h1>{TITLES[route().view] ?? ""}</h1>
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
              Find or run… <Kbd>{MOD} K</Kbd>
            </button>
            <button class="ghost iconbtn" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" onClick={() => setOverlay({ kind: "help" })}>
              <Icon name="help" size={18} />
            </button>
            <button onClick={() => setOverlay({ kind: "create", projectId: current()?.id })}>
              Create <Kbd>C</Kbd>
            </button>
          </header>
          <Switch>
            <Match when={route().view === "home"}>
              <Home />
            </Match>
            <Match when={route().view === "project" && current()}>{(p) => <ProjectView project={p()} />}</Match>
            <Match when={route().view === "project"}>
              <div class="empty">
                That project is gone.{" "}
                <button class="link" onClick={() => go({ view: "home" })}>
                  Go home
                </button>
              </div>
            </Match>
            <Match when={route().view === "ideas"}>
              <ProjectShelf kind="ideas" />
            </Match>
            <Match when={route().view === "shelf"}>
              <ProjectShelf kind="shelf" />
            </Match>
            <Match when={route().view === "settings"}>
              <Settings />
            </Match>
            <Match when={route().view === "import"}>
              <Import />
            </Match>
            <Match when={route().view === "security" && props.security}>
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

const TITLES: Record<string, string> = {
  home: "Home",
  project: "",
  ideas: "Ideas",
  shelf: "Shelf",
  settings: "Settings",
  import: "Import from Jira",
  security: "Security",
};

function Overlays(props: { o: Overlay; hasAuth: boolean }) {
  return (
    <Switch>
      <Match when={props.o.kind === "cmdk" && (props.o as Extract<Overlay, { kind: "cmdk" }>)}>
        {(o) => <CommandBar query={o().query} hasAuth={props.hasAuth} />}
      </Match>
      <Match when={props.o.kind === "create" && (props.o as Extract<Overlay, { kind: "create" }>)}>
        {(o) => <QuickCreate projectId={o().projectId} trackId={o().trackId} status={o().status} />}
      </Match>
      <Match when={props.o.kind === "newProject" && (props.o as Extract<Overlay, { kind: "newProject" }>)}>
        {(o) => <NewProject stage={o().stage} />}
      </Match>
      <Match when={props.o.kind === "stage" && (props.o as Extract<Overlay, { kind: "stage" }>)}>
        {(o) => <StageDialog projectId={o().projectId} stage={o().stage} />}
      </Match>
      <Match when={props.o.kind === "help"}>
        <Help />
      </Match>
      <Match when={props.o.kind === "doneWarn" && (props.o as Extract<Overlay, { kind: "doneWarn" }>)}>
        {(o) => <DoneWarning issueId={o().issueId} patch={o().patch} undo={o().undo} />}
      </Match>
      <Match when={props.o.kind === "pick" && (props.o as Extract<Overlay, { kind: "pick" }>)}>
        {(o) => <Picker field={o().field} issueId={o().issueId} />}
      </Match>
    </Switch>
  );
}

/** Small keyboard picker for s (status) and p (priority). */
function Picker(props: { field: "status" | "priority"; issueId: string }) {
  const issue = () => db.issues[props.issueId];
  const options = (): [string | null, string][] => {
    return props.field === "status"
      ? STATUSES.map((s) => [s, STATUS_LABEL[s]] as [string, string])
      : PRIORITIES.map((p) => [p, p[0].toUpperCase() + p.slice(1)] as [string, string]);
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
          {issue()?.key} · {props.field}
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
  [`${MOD} K`, "Command bar: find tasks and projects, run actions"],
  ["c", "New task (in the project on screen)"],
  ["⇧ P", "New project"],
  ["j / k", "Next / previous task"],
  ["⏎ or o", "Open task"],
  ["esc", "Close panel or dialog"],
  ["t", "Add to / take off Today"],
  ["s", "Change status…"],
  ["p", "Change priority…"],
  ["m", "Add a note"],
  ["e", "Edit summary"],
  ["g h", "Home: Today, Needs you, projects"],
  ["g i", "Ideas"],
  ["g s", "Shelf"],
  ["g j", "Import from Jira (read-only)"],
  ["g ,", "Settings and agent tokens"],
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

/** Keyboard-navigable rows on screen, in order (tasks, and "p:<id>" for projects). */
const navIds = () => [...document.querySelectorAll<HTMLElement>("main [data-nav]")].map((el) => el.dataset.nav!);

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
    const target = openId() ?? (cur && db.issues[cur] ? cur : null);
    const step = (d: number) => {
      if (!ids.length) return;
      const i = cur ? ids.indexOf(cur) : -1;
      const next = ids[Math.min(ids.length - 1, Math.max(0, i < 0 ? 0 : i + d))];
      setCursor(next);
      document.querySelector(`[data-nav="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" });
      if (openId() && db.issues[next]) setOpenId(next);
    };
    const pick = (field: "status" | "priority") => target && setOverlay({ kind: "pick", field, issueId: target });

    if (Date.now() - gAt < 1000) {
      gAt = 0;
      if (e.key === "h") return go({ view: "home" });
      if (e.key === "i") return go({ view: "ideas" });
      if (e.key === "s") return go({ view: "shelf" });
      if (e.key === "j") return go({ view: "import" });
      if (e.key === ",") return go({ view: "settings" });
    }
    switch (e.key) {
      case "g":
        gAt = Date.now();
        return;
      case "c":
        e.preventDefault();
        return setOverlay({ kind: "create", projectId: current()?.id });
      case "P":
        e.preventDefault();
        return setOverlay({ kind: "newProject", stage: "exploring" });
      case "?":
        return setOverlay({ kind: "help" });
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
        if (cur?.startsWith("p:")) openProject(cur.slice(2));
        else if (cur && db.issues[cur]) openIssue(cur);
        return;
      case "Escape":
        if (openId()) setOpenId(null);
        return;
      case "t":
        if (target) planToggle(target);
        return;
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
            <button class="ghost menuitem" role="menuitem" onClick={pick(() => go({ view: "security" }))}>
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
          <div class="muted small ellipsis">{props.email ?? "offline demo"}</div>
        </div>
        <Icon name="more" />
      </button>
    </div>
  );
}
