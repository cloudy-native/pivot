import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, flush, For, Match, onSettled, Show, Switch } from "solid-js";
import type { DoneCheck, Issue, IssuePatch } from "../data/types";
import { awaited, awaitedBuilds, checked } from "../data/gates";
import { byDue, isRun, isWorkflow, prName, readyForDone, unmetChecks, webUrl } from "../data/rules";
import { isOpen, PRIORITIES, STATUS_LABEL, STATUSES } from "../data/types";
import { BuildForm, BuildLine } from "./Builds";
import { TaskHistory } from "./Changes";
import { GateJoin } from "./Gates";
import { Markdown } from "./Markdown";
import { DoneButton } from "./DoneButton";
import { MilestoneNote, shortDate } from "./Milestones";
import { Step } from "./Step";
import { Avatar, CopyButton, Icon, MenuItems, PrNotes, PrPill, relTime, StatusPill, TypeIcon } from "./bits";
import {
  addBuild,
  addComment,
  addRef,
  closePanel,
  db,
  deleteIssue,
  inToday,
  loadDetail,
  openIssue,
  openProject,
  panelFocus,
  planToggle,
  projects,
  projectTracks,
  removeRef,
  repo,
  seesBuilds,
  setBlock,
  setPanelFocus,
  toast,
  updateIssue,
} from "./store";

/** A task: status and where, Done-when checks, links, blocks, notes and work log. */
export function IssuePanel(props: { id: string }) {
  const issue = () => db.issues[props.id];
  const extra = () => db.details[props.id];
  let summaryEl!: HTMLTextAreaElement;
  let commentEl!: HTMLTextAreaElement;
  const [comment, setComment] = createSignal("");
  const [menu, setMenu] = createSignal(false);

  createEffect(
    () => props.id,
    (id) => void loadDetail(id),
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
    return i ? updateIssue(i.id, patch, { undo: label ?? `Updated ${i.key}` }) : undefined;
  };
  /** Selects: put a refused choice back. */
  const choose = (el: HTMLSelectElement, old: string, patch: IssuePatch, label: string) => {
    if (!set(patch, label)) el.value = old;
  };
  const submitComment = () => {
    const body = comment().trim();
    if (!body) return;
    addComment(props.id, body);
    setComment("");
  };
  const unmet = () => issue()?.doneWhen.filter((c) => !c.evidence?.trim()).length ?? 0;
  const needsResolution = () => {
    const i = issue();
    return !!i && (i.status === "dropped" || i.resolution !== "" || unmet() > 0);
  };

  return (
    <Show when={issue()}>
      {(i) => (
        <aside class="panel" tabindex="-1" aria-label={`${i().key} details`}>
          <header>
            <nav class="crumbs" aria-label="Project">
              <button class="crumb" onClick={() => openProject(i().projectId)}>
                <span class="key">{db.projects[i().projectId]?.key}</span>
                <span class="ellipsis">{db.projects[i().projectId]?.name}</span>
              </button>
              <Show when={i().trackId ? db.tracks[i().trackId!] : undefined}>
                {(t) => (
                  <>
                    <span class="muted">›</span>
                    <span class="ellipsis muted">{t().name}</span>
                  </>
                )}
              </Show>
              <span class="muted">›</span>
              <TypeIcon type={i().type} />
              <span class="key">{i().key}</span>
            </nav>
            <button class={{ "ghost iconbtn": true, starred: inToday(i().id) }} title={inToday(i().id) ? "On Today (t)" : "Add to Today (t)"} aria-pressed={inToday(i().id) ? "true" : "false"} onClick={() => planToggle(i().id)}>
              <Icon name="star" size={18} />
            </button>
            <span class="menu" onFocusOut={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setMenu(false)}>
              <button class="ghost iconbtn" aria-label="More actions" aria-haspopup="menu" aria-expanded={menu() ? "true" : "false"} onClick={() => setMenu(!menu())}>
                <Icon name="more" size={18} />
              </button>
              <Show when={menu()}>
                <MenuItems onClose={() => setMenu(false)}>
                  <button class="ghost menuitem" role="menuitem" onClick={() => (setMenu(false), navigator.clipboard?.writeText(i().key))}>
                    Copy key <span class="muted">{i().key}</span>
                  </button>
                  <button class="ghost menuitem danger" role="menuitem" onClick={() => (setMenu(false), deleteIssue(i().id))}>
                    Delete task
                  </button>
                </MenuItems>
              </Show>
            </span>
            <button class="ghost iconbtn" title="Close (Esc)" aria-label="Close" onClick={closePanel}>
              <Icon name="close" size={18} />
            </button>
          </header>
          <textarea
            ref={summaryEl}
            class="title"
            rows={1}
            value={i().summary}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.preventDefault(), e.currentTarget.blur());
              if (e.key === "Escape") undoTyping(e, i().summary);
            }}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim();
              if (v && v !== i().summary) set({ summary: v }, `Renamed ${i().key}`);
            }}
          />
          <Show when={i().external}>
            {(x) => (
              <p class="muted small external">
                Imported from {{ jira: "Jira", github: "GitHub", linear: "Linear" }[x().source]}{" "}
                <a href={x().url} target="_blank" rel="noopener noreferrer">
                  {x().key} ↗
                </a>
                <Show when={i().aliases?.filter((a) => a !== x().key.toUpperCase()).length}>
                  {" "}
                  · was {i().aliases!.filter((a) => a !== x().key.toUpperCase()).join(", ")}
                </Show>
              </p>
            )}
          </Show>
          <Show when={!i().external && i().aliases?.length}>
            <p class="muted small external">Was {i().aliases!.join(", ")}</p>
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
            <Show when={i().status === "needs_you"}>
              <input
                class="where"
                placeholder="Where? e.g. Windows laptop"
                aria-label="Where the human step happens"
                value={i().needsWhere ?? ""}
                onKeyDown={(e) => e.key === "Escape" && undoTyping(e, i().needsWhere ?? "")}
                onChange={(e) => set({ needsWhere: e.currentTarget.value.trim() || null }, `${i().key} place changed`)}
              />
            </Show>
            {/* With checks, it is offered below them once each has evidence. */}
            <Show when={!i().doneWhen.length}>
              <DoneButton issue={i()} />
            </Show>
          </div>
          <Show when={i().status === "needs_you"}>
            <textarea
              class="stepedit"
              rows={2}
              placeholder="What do you need to do or decide?"
              aria-label="The step it needs from you"
              value={i().needsStep ?? ""}
              onBlur={(e) => e.currentTarget.value.trim() !== (i().needsStep ?? "") && set({ needsStep: e.currentTarget.value.trim() }, `${i().key} step changed`)}
            />
            <Step issue={{ ...i(), needsStep: "" }} />
          </Show>
          <Show when={i().answered}>
            {(a) => (
              <p class="small answered">
                <b>You answered:</b> {a().answer}
              </p>
            )}
          </Show>

          <BeforeStart issue={i()} />
          <DoneWhen issue={i()} set={set} />

          <Show when={needsResolution()}>
            <label class="field block">
              <span>Resolution</span>
              <textarea
                rows={2}
                placeholder={i().status === "dropped" ? "Why it was dropped" : "Why it is Done without evidence (optional)"}
                value={i().resolution}
                onBlur={(e) => e.currentTarget.value !== i().resolution && set({ resolution: e.currentTarget.value }, `${i().key} resolution`)}
              />
            </label>
          </Show>

          <div class="fields">
            <label class="field">
              <span>Project</span>
              <select
                value={i().projectId}
                onChange={(e) => choose(e.currentTarget, i().projectId, { projectId: e.currentTarget.value, trackId: null, milestoneId: null }, `${i().key} moved`)}
              >
                <For each={projects()}>{(p) => <option value={p.id}>{p.name}</option>}</For>
              </select>
            </label>
            <label class="field">
              <span>Track</span>
              <select value={i().trackId ?? ""} onChange={(e) => choose(e.currentTarget, i().trackId ?? "", { trackId: e.currentTarget.value || null }, `${i().key} track changed`)}>
                <option value="">None</option>
                <For each={projectTracks(i().projectId)}>{(t) => <option value={t.id}>{t.name}</option>}</For>
              </select>
            </label>
            <label class="field">
              <span>Milestone</span>
              <select value={i().milestoneId ?? ""} onChange={(e) => choose(e.currentTarget, i().milestoneId ?? "", { milestoneId: e.currentTarget.value || null }, `${i().key} milestone changed`)}>
                <option value="">None</option>
                <For each={Object.values(db.milestones).filter((m) => m.projectId === i().projectId && (m.state === "open" || m.id === i().milestoneId)).sort(byDue)}>
                  {(m) => (
                    <option value={m.id}>
                      {m.name}
                      {m.state === "open" ? (m.due ? ` · ${shortDate(m.due)}` : "") : ` (${m.state})`}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <Show when={db.milestones[i().milestoneId ?? ""]}>{(m) => <MilestoneNote milestone={m()} />}</Show>
            <label class="field">
              <span>Type</span>
              <select value={i().type} onChange={(e) => choose(e.currentTarget, i().type, { type: e.currentTarget.value as Issue["type"] }, `${i().key} type changed`)}>
                <option value="task">Task</option>
                <option value="bug">Bug</option>
              </select>
            </label>
            <label class="field">
              <span>Priority</span>
              <select value={i().priority} onChange={(e) => choose(e.currentTarget, i().priority, { priority: e.currentTarget.value as Issue["priority"] }, `${i().key} priority changed`)}>
                <For each={PRIORITIES}>{(p) => <option value={p}>{p[0].toUpperCase() + p.slice(1)}</option>}</For>
              </select>
            </label>
            <label class="field">
              <span>Labels</span>
              <input
                value={i().labels.join(", ")}
                placeholder="comma, separated"
                onKeyDown={(e) => e.key === "Escape" && undoTyping(e, i().labels.join(", "))}
                onChange={(e) => set({ labels: e.currentTarget.value.split(",").map((s) => s.trim()).filter(Boolean) }, `${i().key} labels changed`)}
              />
            </label>
          </div>

          <Description issue={i()} set={set} />

          <Show when={i().supersededBy ? db.issues[i().supersededBy!] : undefined}>
            {(s) => (
              <p class="small">
                Superseded by{" "}
                <button class="link" onClick={() => openIssue(s().id)}>
                  {s().key} {s().summary}
                </button>
              </p>
            )}
          </Show>

          <Links issue={i()} />

          <Show when={extra()?.artifacts.length}>
            <h3>Artifacts</h3>
            <ul class="plain lined">
              <For each={extra()!.artifacts}>
                {(a) => (
                  <li>
                    <span class="kind">{a.kind}</span>
                    {/* A path can't be opened from a browser, so it is there to copy. */}
                    <Show
                      when={/^https?:\/\//i.test(a.location)}
                      fallback={
                        <>
                          <span class="ellipsis" title={a.name}>
                            {a.name}
                          </span>
                          <code class="under ellipsis" title={a.location}>
                            {a.location}
                          </code>
                          <CopyButton text={a.location} label={`Copy where ${a.name} is`} />
                        </>
                      }
                    >
                      <a href={a.location} target="_blank" rel="noopener noreferrer" class="ellipsis" title={`${a.name}\n${a.location}`}>
                        {a.name}
                      </a>
                    </Show>
                    <span class="lozenge">{a.status}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>

          <h3>Activity</h3>
          <ul class="comments">
            <For each={extra()?.comments ?? []}>
              {(c) => (
                <li class={{ log: c.kind === "log" }}>
                  <Avatar user={db.users[c.authorId]} size={24} />
                  <div>
                    <b>{c.kind === "log" ? "Agent work log" : db.users[c.authorId]?.name}</b> <span class="muted">{relTime(c.createdAt)}</span>
                    <Markdown text={c.body} />
                  </div>
                </li>
              )}
            </For>
          </ul>
          <textarea
            ref={commentEl}
            rows={2}
            placeholder="Add a note… (⏎ to save, ⇧⏎ newline)"
            value={comment()}
            onInput={(e) => setComment(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), submitComment());
              if (e.key === "Escape") e.currentTarget.blur();
            }}
          />
          <TaskHistory id={i().id} />
          <p class="muted small">
            Created {relTime(i().createdAt)} · Updated {relTime(i().updatedAt)}
          </p>
        </aside>
      )}
    </Show>
  );
}

/** The description as it reads; press it, or Edit, to change its Markdown. */
function Description(props: { issue: Issue; set: (p: IssuePatch, label?: string) => unknown }) {
  /** The task being edited, so that moving on to another one shows that one. */
  const [editing, setEditing] = createSignal<string | null>(null);
  let field: HTMLTextAreaElement | undefined;
  const open = () => editing() === props.issue.id || !props.issue.description.trim();
  const edit = () => {
    setEditing(props.issue.id);
    flush();
    field?.focus();
  };
  return (
    <section class="description">
      <h3>
        Description{" "}
        <Show when={!open()}>
          <button class="link small" aria-label="Edit description" onClick={edit}>
            Edit
          </button>
        </Show>
      </h3>
      <Show
        when={open()}
        fallback={
          <div
            class="mdview"
            onClick={(e) => {
              // Following a link or selecting text isn't asking to edit.
              if (!(e.target as HTMLElement).closest("a") && getSelection()?.isCollapsed !== false) edit();
            }}
          >
            <Markdown text={props.issue.description} />
          </div>
        }
      >
        <textarea
          ref={(el) => (field = el)}
          rows={5}
          aria-label="Description"
          value={props.issue.description}
          placeholder="Context for you and your agents. Markdown works."
          onFocus={() => setEditing(props.issue.id)}
          onBlur={(e) => {
            const v = e.currentTarget.value;
            setEditing(null);
            if (v !== props.issue.description) props.set({ description: v }, `${props.issue.key} description edited`);
          }}
        />
      </Show>
    </section>
  );
}

/** Escape in a field that saves on leaving it: put the stored text back, then leave. */
const undoTyping = (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }, stored: string) => {
  e.currentTarget.value = stored;
  e.currentTarget.blur();
};

/** The tasks and builds this one waits for. They are added further down, with the + beside Links. */
function BeforeStart(props: { issue: Issue }) {
  let list!: HTMLUListElement;
  const tasks = () => db.details[props.issue.id]?.blockedBy ?? [];
  const builds = () => db.details[props.issue.id]?.builds ?? [];
  const states = () => [...awaited(tasks()), ...awaitedBuilds(builds())].map((x) => x.state);
  return (
    <Show when={states().length}>
      <section class="beforestart">
        <h3>Before it can start</h3>
        <div class="gated">
          <ul ref={list}>
            <For each={tasks()} keyed={(b) => b.id}>
              {(b) => (
                <li>
                  <button class="link ellipsis" title={`${b().key} ${b().summary}`} onClick={() => openIssue(b().id)}>
                    {b().key} {b().summary}
                  </button>
                  <StatusPill status={b().status} />
                  <button class="link muted" aria-label={`Don't wait for ${b().key}`} title="Remove" onClick={() => setBlock(b().id, props.issue.id, false)}>
                    ×
                  </button>
                </li>
              )}
            </For>
            <For each={builds()} keyed={(b) => b.id}>
              {(b) => <BuildLine issueId={props.issue.id} build={b()} />}
            </For>
          </ul>
          <GateJoin to="start" states={states()} open={states().every((s) => s === "in")} list={() => list} />
        </div>
      </section>
    </Show>
  );
}

/** Done-when checks: the task is ready for Done when each has evidence. */
function DoneWhen(props: { issue: Issue; set: (p: IssuePatch, label?: string) => unknown }) {
  const [text, setText] = createSignal("");
  let list!: HTMLUListElement;
  let adding!: HTMLInputElement;
  const checks = () => props.issue.doneWhen;
  const save = (next: DoneCheck[], label: string) => props.set({ doneWhen: next }, `${props.issue.key} ${label}`);
  const remove = (n: number) => save(checks().filter((_, k) => k !== n).map((x) => ({ ...x })), "check removed");
  /** By keyboard: stay in the box that takes its place, or go to "Add a check" after the last. */
  const removeHere = (n: number) => {
    remove(n);
    flush();
    (list.querySelectorAll<HTMLElement>(".evidence")[n] ?? adding).focus();
  };
  return (
    <section class="donewhen">
      <h3>
        Done when{" "}
        <span class="muted small">
          {checks().filter((c) => c.evidence).length}/{checks().length} with evidence
        </span>
      </h3>
      <div class="gated">
        <ul ref={list}>
          {/* By place: saving replaces every check, and rows drawn again would lose the focus on its way to the next box. */}
          <For each={checks()} keyed={false}>
            {(c, n) => (
              <li class={{ met: !!c().evidence }}>
                <span class="grow">{c().text}</span>
                <textarea
                  class="evidence"
                  rows={1}
                  aria-label={`Evidence for: ${c().text}`}
                  aria-keyshortcuts="Meta+Backspace Control+Backspace"
                  placeholder="Evidence: link, test run, note"
                  value={c().evidence ?? ""}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), e.currentTarget.blur());
                    if (e.key === "Escape") undoTyping(e, c().evidence ?? "");
                    // Nothing saved here either: clearing a box must not run on into removing its check.
                    if (e.key === "Backspace" && (e.metaKey || e.ctrlKey) && !e.repeat && !e.currentTarget.value && !c().evidence) (e.preventDefault(), removeHere(n));
                  }}
                  onChange={(e) => {
                    const evidence = e.currentTarget.value.trim() || null;
                    if (evidence === (c().evidence ?? null)) return;
                    save(checks().map((x, k) => (k === n ? { ...x, evidence } : { ...x })), "evidence");
                  }}
                />
                {/* Not a Tab stop, so that Tab goes from box to box; the keyboard has the shortcut above. */}
                <button class="link muted" tabindex="-1" aria-label="Remove check" title="Remove check" onClick={() => remove(n)}>
                  ×
                </button>
              </li>
            )}
          </For>
        </ul>
        <Show when={checks().length}>
          <GateJoin to="close" states={checked(props.issue).map((c) => c.state)} open={!unmetChecks(props.issue).length} list={() => list} />
        </Show>
      </div>
      <Show when={checks().length && readyForDone(props.issue)}>
        <p class="offer">
          <span>Every check has evidence.</span>
          <DoneButton issue={props.issue} main />
        </p>
      </Show>
      <input
        ref={adding}
        placeholder="+ Add a check, e.g. “loads in Reaper on Windows” ⏎"
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !text().trim()) return;
          e.preventDefault();
          save([...checks().map((x) => ({ ...x })), { text: text().trim(), evidence: null }], "check added");
          setText("");
        }}
      />
    </section>
  );
}

type Adding = "pr" | "link" | "blockedBy" | "blocks" | "build";
const ADD: Record<Adding, string> = { pr: "Pull request", link: "Link", blockedBy: "Blocked by a task", blocks: "Blocks a task", build: "Wait for a build" };

/** PRs, commits, docs, and the tasks this one blocks. The + opens the fields for one thing to add, blockers and builds too. */
function Links(props: { issue: Issue }) {
  const extra = () => db.details[props.issue.id];
  const [menu, setMenu] = createSignal(false);
  const [form, setForm] = createSignal<{ kind: Adding; workflow?: string } | null>(null);
  // Moving on to another task closes it.
  createEffect(
    () => props.issue.id,
    () => void setForm(null),
  );
  const kinds = () => (Object.keys(ADD) as Adding[]).filter((k) => k !== "build" || repo.github);
  let section!: HTMLElement;
  let plus!: HTMLButtonElement;
  const pick = (kind: Adding) => {
    setMenu(false);
    setForm({ kind });
  };
  /** Back to the +, unless you have gone on to something else meanwhile. */
  const close = () => {
    const at = document.activeElement;
    const here = !at || at === document.body || section.contains(at);
    setForm(null);
    flush();
    if (here) plus.focus({ preventScroll: true });
  };
  return (
    <section ref={section} class="links">
      <div class="linkhead">
        <h3>Links</h3>
        <span class="menu" onFocusOut={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setMenu(false)}>
          <button ref={plus} class="ghost iconbtn" title="Add a pull request, link, block or build" aria-label="Add to Links" aria-haspopup="menu" aria-expanded={menu() ? "true" : "false"} onClick={() => setMenu(!menu())}>
            <Icon name="plus" size={18} />
          </button>
          <Show when={menu()}>
            <MenuItems onClose={() => setMenu(false)}>
              <For each={kinds()}>
                {(k) => (
                  <button class="ghost menuitem" role="menuitem" onClick={() => pick(k)}>
                    {ADD[k]}
                  </button>
                )}
              </For>
            </MenuItems>
          </Show>
        </span>
      </div>
      <ul class="plain lined">
        <For each={extra()?.refs ?? []}>
          {(r) => (
            <li>
              <span class="kind">{r.kind}</span>
              <a href={r.url} target="_blank" rel="noopener noreferrer" class="ellipsis" title={r.title ? `${r.title}\n${r.url}` : r.url}>
                {r.title || prName(r.url) || r.url}
              </a>
              <Show when={r.pr}>{(pr) => (
                <>
                  <PrPill pr={pr()} />
                  <PrNotes pr={pr()} />
                </>
              )}</Show>
              <button class="link muted" aria-label={`Remove link ${r.title || r.url}`} title="Remove link" onClick={() => removeRef(props.issue.id, { ...r })}>
                ×
              </button>
            </li>
          )}
        </For>
        <For each={extra()?.blocks ?? []}>
          {(b) => (
            <li>
              <span class="kind">blocks</span>
              <button class="link ellipsis" title={`${b.key} ${b.summary}`} onClick={() => openIssue(b.id)}>
                {b.key} {b.summary}
              </button>
              <StatusPill status={b.status} />
              <button class="link muted" aria-label={`Stop blocking ${b.key}`} title="Remove" onClick={() => setBlock(props.issue.id, b.id, false)}>
                ×
              </button>
            </li>
          )}
        </For>
      </ul>
      <Show when={form()} keyed>
        {(f) => {
          // Not one opened while this one was saving.
          const added = () => void (form() === f && close());
          return (
            <AddForm label={ADD[f.kind]} onClose={close}>
              <Switch fallback={<BlockFields issue={props.issue} dir={f.kind as "blocks" | "blockedBy"} onAdded={added} />}>
                <Match when={f.kind === "pr" || f.kind === "link"}>
                  <LinkFields issue={props.issue} pr={f.kind === "pr"} onAdded={added} onWorkflow={(workflow) => void (form() === f && setForm({ kind: "build", workflow }))} />
                </Match>
                <Match when={f.kind === "build"}>
                  <BuildForm issue={props.issue} workflow={f.workflow} onAdded={added} />
                </Match>
              </Switch>
            </AddForm>
          );
        }}
      </Show>
    </section>
  );
}

/** One thing being added: its name, its fields and a way out. The first empty field gets the focus, Escape closes. */
function AddForm(props: { label: string; onClose: () => void; children: JSX.Element }) {
  let el!: HTMLDivElement;
  onSettled(() => [...el.querySelectorAll("input")].find((x) => !x.value)?.focus());
  return (
    <div
      ref={el}
      class="inlineform addlink"
      role="group"
      aria-label={props.label}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
      }}
    >
      <span class="muted small">{props.label}</span>
      {props.children}
      <button class="ghost small" onClick={() => props.onClose()}>
        Cancel
      </button>
    </div>
  );
}

/** Any address, and it says what it is: a PR, or for a run on GitHub Actions a build to wait for. */
function LinkFields(props: { issue: Issue; pr: boolean; onAdded: () => void; onWorkflow: (url: string) => void }) {
  const [url, setUrl] = createSignal("");
  const [asking, setAsking] = createSignal(false);
  let busy = false;
  const isBuild = (link: string) => isRun(link) || isWorkflow(link);
  const save = async (link: string) => {
    const { id, key } = props.issue;
    // A finished task waits for nothing.
    if (!isBuild(link) || !isOpen(props.issue.status) || !(await seesBuilds())) return addRef(id, link);
    // A workflow runs on something: ask what, in the fields for a build.
    if (isWorkflow(link)) return props.onWorkflow(link), false;
    const added = await addBuild(id, { workflow: link, ref: "" });
    // It is listed at the top of the task, maybe out of sight.
    if (added) toast(`${key} waits for the build`);
    return added;
  };
  const add = async () => {
    if (busy || !url().trim()) return;
    const link = webUrl(url());
    if (!link) return toast(`"${url().trim()}" isn't a web address`, undefined, true);
    busy = true;
    setAsking(isBuild(link));
    const added = await save(link);
    busy = false;
    setAsking(false);
    if (added) props.onAdded();
  };
  return (
    <>
      <input
        placeholder={props.pr ? "Paste a pull request URL" : "Paste a commit, doc or build URL"}
        aria-label={props.pr ? "Address of a pull request" : "Address of a commit, doc or build"}
        value={url()}
        onInput={(e) => setUrl(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void add())}
      />
      <button class="ghost small" disabled={!url().trim() || asking()} onClick={() => void add()}>
        {asking() ? "Asking GitHub…" : "Add"}
      </button>
    </>
  );
}

function BlockFields(props: { issue: Issue; dir: "blocks" | "blockedBy"; onAdded: () => void }) {
  const [block, setBlockKey] = createSignal("");
  let busy = false;
  const add = async () => {
    const key = block().trim().toUpperCase();
    if (busy || !key) return;
    const { id, key: own } = props.issue;
    const other = Object.values(db.issues).find((x) => x.key === key);
    if (!other) return toast(`No task ${key}`, undefined, true);
    busy = true;
    const added = await (props.dir === "blocks" ? setBlock(id, other.id, true) : setBlock(other.id, id, true));
    busy = false;
    if (!added) return;
    // It is listed at the top of the task, maybe out of sight.
    if (props.dir === "blockedBy") toast(`${own} waits for ${other.key}`);
    props.onAdded();
  };
  return (
    <>
      <input
        class="keyin"
        placeholder="KEY-12"
        aria-label="Task key"
        value={block()}
        onInput={(e) => setBlockKey(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void add())}
      />
      <button class="ghost small" disabled={!block().trim()} onClick={() => void add()}>
        Add
      </button>
    </>
  );
}
