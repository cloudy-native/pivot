import type { JSX } from "@solidjs/web";
import { createSignal, For, lazy, Loading, Match, onSettled, Show, Switch } from "solid-js";
import { canReset } from "../data/backend";
import { PRIORITIES, STATUS_LABEL, STATUSES } from "../data/types";
import { HELP_LINKS } from "../links";
import { Logo } from "../Logo";
import { Avatar, Icon, type IconName, isMac, Kbd, MenuItems, Modal, MOD, ProjBadge } from "./bits";
import { isRedoKey, isUndoKey } from "./history";
import { focusRow } from "./focus";
import { CommandBar } from "./CommandBar";
import { Costs, HistoryTabs } from "./Costs";
import { AllTasks } from "./Filters";
import { Home, ProjectShelf } from "./Home";
import { Import } from "./Import";
import { IssuePanel } from "./IssuePanel";
import { ProjectView } from "./ProjectView";
import { DoneWarning, DropDialog, NewProject, OffScreenWarning, QuickCreate, StageDialog } from "./QuickCreate";
import { followClock } from "./clock";
import { PullToRefresh } from "./PullToRefresh";
import { CloseMilestone } from "./Milestones";
import { River } from "./River";
import { Settings } from "./Settings";
import {
  current,
  closePanel,
  cursor,
  db,
  dismissToast,
  newBuild,
  setNewBuild,
  followChanges,
  followAddress,
  followNotifications,
  go,
  home,
  load,
  me,
  navOpen,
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
  setNavOpen,
  setOpenId,
  setOverlay,
  toasts,
  undoLast,
  redoLast,
  refreshNow,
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
    let stop: (() => void) | undefined;
    let left = false;
    load().then(
      () => {
        if (left) return;
        // Notifications first: following the address drops the "?task=" they open Stephen with.
        const stops = [followClock(), followChanges(), followNotifications(), followAddress()];
        stop = () => stops.forEach((f) => f());
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      left = true;
      stop?.();
    };
  });
  useShortcuts();

  return (
    <>
    {/* Waking can happen on any call, not just the first load: show it over whatever is on screen. */}
    <Show when={waking() && !error()}>
      <Loading fallback={<div class="backdrop wk-backdrop"><div class="modal waking">Waking Stephen…</div></div>}>
        <Waking />
      </Loading>
    </Show>
    <Show when={db.ready} fallback={
        <div class="boot">
          <Show when={error()} fallback="Loading…">
            {(e) => (
              <div class="blocked">
                <p>{e()}</p>
                <Show when={props.onSignOut}>
                  <button onClick={() => props.onSignOut?.()}>Sign out</button>
                </Show>
              </div>
            )}
          </Show>
        </div>
      }>
      <div class={{ ws: true, withpanel: !!openId(), navclosed: !navOpen() }} inert={waking() || undefined}>
        <nav class={{ side: true, closed: !navOpen() }} aria-label="App">
          <div class="brandrow">
            <button class="ghost iconbtn navtoggle" title={navOpen() ? "Close sidebar ([)" : "Open sidebar ([)"} aria-label={navOpen() ? "Close sidebar" : "Open sidebar"} aria-expanded={navOpen() ? "true" : "false"} onClick={() => setNavOpen(!navOpen())}>
              <Icon name="panel" size={18} />
            </button>
            <button class="brand link" aria-label="Stephen home" onClick={() => go({ view: "home" })}>
              <Logo size={22} />
              <span class="label">Stephen</span>
            </button>
          </div>
          <NavLink icon="home" label="Home" hint="g h" on={route().view === "home"} onClick={() => go({ view: "home" })}>
            <Show when={db.plan?.items.length}>
              <span class="navcount">{db.plan!.items.filter((x) => x.status !== "done" && x.status !== "dropped").length}</span>
            </Show>
          </NavLink>
          <NavLink icon="backlog" label="Tasks" hint="g t" on={route().view === "tasks"} onClick={() => go({ view: "tasks" })} />
          <NavLink icon="bulb" label="Ideas" hint="g i" on={route().view === "ideas"} onClick={() => go({ view: "ideas" })}>
            <span class="navcount">{projects().filter((p) => p.stage === "spark").length}</span>
          </NavLink>
          <NavLink icon="shelf" label="Shelf" hint="g s" on={route().view === "shelf"} onClick={() => go({ view: "shelf" })} />
          <NavLink icon="history" label="History" hint="g y" on={route().view === "history" || route().view === "cost"} onClick={() => go({ view: "history" })} />
          <div class="navsep">Projects</div>
          <div class="navprojects">
            <For each={home().alive}>
              {(a) => (
                <button
                  class={{ navlink: true, proj: true, on: current()?.id === a.project.id }}
                  title={a.stale ? `${a.project.name}: idle ${a.idle} days` : a.project.name}
                  onClick={() => openProject(a.project.id)}
                >
                  <ProjBadge project={a.project} size="xs" title="" />
                  <span class="label ellipsis">{a.project.name}</span>
                  <Show when={a.stale}>
                    <span class="staledot" aria-label="Idle past its window" />
                  </Show>
                </button>
              )}
            </For>
          </div>
          <NavLink icon="plus" label="New project" hint="⇧ P" muted onClick={() => setOverlay({ kind: "newProject", stage: "exploring" })} />
          <span class="spacer" />
          <div class="navsep">Help</div>
          <For each={HELP_LINKS}>
            {(n) => (
              <a class="navlink" href={n.href} target="_blank" rel="noopener" title={`${n.label} (opens in a new tab)`} aria-label={`${n.label} (opens in a new tab)`}>
                <Icon name={n.icon} />
                <span class="label">{n.label}</span>
                <span class="navcount">↗</span>
              </a>
            )}
          </For>
          <div class="navsep" />
          <NavLink icon="import" label="Import" hint="g j" on={route().view === "import"} onClick={() => go({ view: "import" })} />
          <NavLink icon="settings" label="Settings" hint="g ," on={route().view === "settings"} onClick={() => go({ view: "settings" })} />
          <AccountMenu email={props.email} onSignOut={props.onSignOut} security={!!props.security} />
        </nav>

        <main class="main">
          <header class="top">
            <h1>{TITLES[route().view] ?? ""}</h1>
            <Show when={route().view === "history" || route().view === "cost"}>
              <HistoryTabs on={route().view as "history" | "cost"} />
            </Show>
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
            <button class="ghost find" aria-label="Find or run" onClick={() => setOverlay({ kind: "cmdk" })}>
              <Icon name="search" size={18} />
              <span class="wide">Find or run…</span> <Kbd>{MOD} K</Kbd>
            </button>
            <button class="ghost iconbtn help" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" onClick={() => setOverlay({ kind: "help" })}>
              <Icon name="help" size={18} />
            </button>
            <button class="create" onClick={() => setOverlay({ kind: "create", projectId: current()?.id })}>
              <Icon name="plus" size={18} />
              <span class="wide">Create</span> <Kbd>C</Kbd>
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
            <Match when={route().view === "tasks"}>
              <AllTasks />
            </Match>
            <Match when={route().view === "ideas"}>
              <ProjectShelf kind="ideas" />
            </Match>
            <Match when={route().view === "shelf"}>
              <ProjectShelf kind="shelf" />
            </Match>
            <Match when={route().view === "history"}>
              <River />
            </Match>
            <Match when={route().view === "cost"}>
              <Costs />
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

        <PullToRefresh />

        <Show when={overlay()}>{(o) => <Overlays o={o()} hasAuth={!!props.security} />}</Show>

        <div class="toasts" aria-live="polite">
          <Show when={newBuild()}>
            <div class="toast">
              <span>A new version of Stephen is ready.</span>
              <button class="link" disabled={!!pending()} onClick={() => location.reload()}>
                Reload
              </button>
              <button class="link muted" aria-label="Dismiss" onClick={() => setNewBuild(null)}>
                ×
              </button>
            </div>
          </Show>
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
    </>
  );
}

/** A sidebar entry; closed, only its icon shows and the label becomes the tooltip. */
function NavLink(props: { icon: IconName; label: string; hint?: string; on?: boolean; muted?: boolean; onClick: () => void; children?: JSX.Element }) {
  return (
    <button
      class={{ navlink: true, on: !!props.on, muted: !!props.muted }}
      title={props.hint ? `${props.label} (${props.hint})` : props.label}
      aria-label={props.label}
      onClick={props.onClick}
    >
      <Icon name={props.icon} />
      <span class="label">{props.label}</span>
      {props.children}
    </button>
  );
}

const TITLES: Record<string, string> = {
  home: "Home",
  project: "",
  tasks: "Tasks",
  ideas: "Ideas",
  shelf: "Shelf",
  history: "History",
  cost: "History",
  settings: "Settings",
  import: "Import",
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
      <Match when={props.o.kind === "drop" && (props.o as Extract<Overlay, { kind: "drop" }>)}>
        {(o) => <DropDialog issueId={o().issueId} patch={o().patch} undo={o().undo} />}
      </Match>
      <Match when={props.o.kind === "closeMilestone" && (props.o as Extract<Overlay, { kind: "closeMilestone" }>)}>
        {(o) => <CloseMilestone milestoneId={o().milestoneId} state={o().state} />}
      </Match>
      <Match when={props.o.kind === "offScreen" && (props.o as Extract<Overlay, { kind: "offScreen" }>)}>
        {(o) => <OffScreenWarning {...o()} />}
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
            <button class={{ pickrow: true, on: sel() === i() }} onFocus={() => setSel(i())} onMouseMove={() => setSel(i())} onClick={() => pick(v)}>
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
  ["⏎ or o", "Open task; again to move into its panel"],
  [`${MOD} ⌫`, "In an empty evidence box: remove that check"],
  ["esc", "Close panel or dialog"],
  ["t", "Add to / take off Today"],
  ["s", "Change status…"],
  ["p", "Change priority…"],
  ["m", "Add a note"],
  ["e", "Edit summary"],
  ["g h", "Home: Today, Needs you, projects"],
  ["g t", "Tasks in every project, starting with Doing"],
  ["g i", "Ideas"],
  ["g s", "Shelf"],
  ["g y", "History: what changed and who did it"],
  ["g j", "Import from Jira, GitHub or Linear"],
  ["g ,", "Settings and agent tokens"],
  [`${MOD} Z`, "Undo"],
  [isMac ? "⇧⌘ Z" : "Ctrl ⇧ Z / Ctrl Y", "Redo"],
  ["[", "Open or close the sidebar"],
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
const navRows = () => [...document.querySelectorAll<HTMLElement>("main [data-nav]")];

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
    if (isUndoKey(e) || isRedoKey(e, isMac)) {
      e.preventDefault();
      // A dialog hides what would change, and may be the one asking about it.
      if (!overlay()) isUndoKey(e) ? undoLast() : redoLast();
      return;
    }
    if (mod || e.altKey) return;
    if (overlay()) {
      if (e.key === "Escape") setOverlay(null);
      return;
    }

    const cur = cursor();
    const target = openId() ?? (cur && db.issues[cur] ? cur : null);
    const step = (d: number) => {
      const rows = navRows();
      if (!rows.length) return;
      // A task can be on Home twice, so go on from the row with the focus.
      const on = document.activeElement?.closest<HTMLElement>("main [data-nav]");
      const i = on ? rows.indexOf(on) : rows.findIndex((r) => r.dataset.nav === cur);
      const row = rows[Math.min(rows.length - 1, Math.max(0, i < 0 ? 0 : i + d))];
      const next = row.dataset.nav!;
      setCursor(next);
      focusRow(row);
      row.scrollIntoView({ block: "nearest" });
      if (openId() && db.issues[next]) setOpenId(next, "replace");
    };
    /** On the row of the task that is open: go into its panel. */
    const enterPanel = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement;
      if (!openId() || openId() !== cur || !(at === document.body || at.matches("main [data-nav], main [data-nav] > .trow"))) return false;
      e.preventDefault();
      document.querySelector<HTMLElement>(".panel")?.focus();
      return true;
    };
    const pick = (field: "status" | "priority") => target && setOverlay({ kind: "pick", field, issueId: target });

    if (Date.now() - gAt < 1000) {
      gAt = 0;
      if (e.key === "h") return go({ view: "home" });
      if (e.key === "t") return go({ view: "tasks" });
      if (e.key === "i") return go({ view: "ideas" });
      if (e.key === "s") return go({ view: "shelf" });
      if (e.key === "y") return go({ view: "history" });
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
      case "[":
        e.preventDefault();
        return setNavOpen(!navOpen());
      case "j":
      case "ArrowDown":
        e.preventDefault();
        return step(1);
      case "k":
      case "ArrowUp":
        e.preventDefault();
        return step(-1);
      case "Enter":
        if (enterPanel(e)) return;
        // The browser presses a focused button or link itself.
        if ((e.target as HTMLElement).closest("button, a, summary")) return;
      case "o":
        if (enterPanel(e)) return;
        if (cur?.startsWith("p:")) openProject(cur.slice(2));
        else if (cur && db.issues[cur]) openIssue(cur);
        return;
      case " ":
        // A row isn't a button, so the browser would scroll instead.
        if (!(e.target as HTMLElement).matches("main [data-nav][tabindex]")) return;
        e.preventDefault();
        if (cur && db.issues[cur]) openIssue(cur);
        return;
      case "Escape":
        closePanel();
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
    // Tab and clicks move the selection too.
    const onFocus = (e: FocusEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>("main [data-nav]");
      if (row) setCursor(row.dataset.nav!);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
    };
  });
}

/** Account and rarely used actions, out of the main nav. */
function AccountMenu(props: { email?: string; onSignOut?: () => void; security: boolean }) {
  const [open, setOpen] = createSignal(false);
  let el!: HTMLDivElement;
  onSettled(() => {
    const down = (e: MouseEvent) => !el.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", down, true);
    return () => {
      window.removeEventListener("mousedown", down, true);
    };
  });
  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <div class="mewrap" ref={el} onFocusOut={(e) => e.relatedTarget && !el.contains(e.relatedTarget as Node) && setOpen(false)}>
      <Show when={open()}>
        <MenuItems onClose={() => setOpen(false)}>
          <button class="ghost menuitem" role="menuitem" onClick={pick(() => void refreshNow())}>
            Refresh
          </button>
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
        </MenuItems>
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
