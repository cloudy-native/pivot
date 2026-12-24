import { createSignal, For, onSettled, Show } from "solid-js";
import { unmetChecks } from "../data/rules";
import type { Issue, IssuePatch, IssueType, Project, Stage, Status } from "../data/types";
import { ACTIVE_STAGES, isOpen, STAGE_HINT, STAGE_LABEL, STAGES } from "../data/types";
import { PROJECT_COLORS, projectKey, projectShort } from "../data/rules";
import { badgeError, BadgeEditor, Modal } from "./bits";
import { arrowKeys } from "./focus";
import { createIssue, createProject, db, openIssue, openProject, projects, projectTracks, setCursor, setOverlay, updateIssue, updateProject, type Overlay } from "./store";

/** C opens, ⏎ creates, "create another" keeps it open. */
export function QuickCreate(props: { projectId?: string; trackId?: string | null; status?: Status }) {
  const firstAlive = () => projects().find((p) => ACTIVE_STAGES.includes(p.stage))?.id ?? projects()[0]?.id ?? "";
  const [summary, setSummary] = createSignal("");
  const [type, setType] = createSignal<IssueType>("task");
  const [projectId, setProjectId] = createSignal(() => props.projectId ?? firstAlive());
  const [trackId, setTrackId] = createSignal(() => props.trackId ?? "");
  const [later, setLater] = createSignal(() => props.status === "later");
  const [another, setAnother] = createSignal(false);
  let input!: HTMLInputElement;
  onSettled(() => input.focus());

  const close = () => setOverlay(null);
  const submit = (e: Event) => {
    e.preventDefault();
    const s = summary().trim();
    if (!s || !projectId()) return;
    const created = createIssue({
      projectId: projectId(),
      summary: s,
      type: type(),
      trackId: trackId() || null,
      status: later() ? "later" : (props.status ?? "ready"),
      rank: Date.now(),
    });
    if (!created) return;
    setCursor(created.id);
    if (another()) {
      setSummary("");
      input.focus();
    } else close();
  };

  return (
    <Modal onClose={close} label="New task" class="create">
      <form onSubmit={submit}>
        <h2>New task</h2>
        <input ref={input} placeholder="What needs doing?" value={summary()} onInput={(e) => setSummary(e.currentTarget.value)} />
        <div class="row-fields">
          <select aria-label="Project" value={projectId()} onChange={(e) => (setProjectId(e.currentTarget.value), setTrackId(""))}>
            <For each={projects()}>{(p) => <option value={p.id}>{p.name}</option>}</For>
          </select>
          <select aria-label="Track" value={trackId()} onChange={(e) => setTrackId(e.currentTarget.value)}>
            <option value="">No track</option>
            <For each={projectTracks(projectId()).filter((t) => t.state === "active")}>{(t) => <option value={t.id}>{t.name}</option>}</For>
          </select>
          <select aria-label="Type" value={type()} onChange={(e) => setType(e.currentTarget.value as IssueType)}>
            <option value="task">Task</option>
            <option value="bug">Bug</option>
          </select>
        </div>
        <div class="row-fields">
          <label class="check">
            <input type="checkbox" checked={later()} onChange={(e) => setLater(e.currentTarget.checked)} /> Later, not now
          </label>
          <label class="check">
            <input type="checkbox" checked={another()} onChange={(e) => setAnother(e.currentTarget.checked)} /> Create another
          </label>
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={!summary().trim() || !projectId()}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** A new project, or a captured idea (Spark). */
export function NewProject(props: { stage?: Stage }) {
  const [name, setName] = createSignal("");
  const [brief, setBrief] = createSignal("");
  const [stage, setStage] = createSignal<Stage>(() => props.stage ?? "spark");
  const [busy, setBusy] = createSignal(false);
  // The badge follows the name until it's edited.
  const [typedShort, setTypedShort] = createSignal<string | null>(null);
  const [color, setColor] = createSignal<string>(PROJECT_COLORS[Object.keys(db.projects).length % PROJECT_COLORS.length]);
  const autoShort = () => {
    const ps = Object.values(db.projects);
    return projectShort(name() || "P", projectKey(name() || "P", ps.map((p) => p.key)), ps.map((p) => p.short));
  };
  const short = () => typedShort() ?? autoShort();
  const shortError = () => (typedShort() === null ? null : badgeError(short(), Object.values(db.projects)));
  let input!: HTMLInputElement;
  onSettled(() => input.focus());
  const close = () => setOverlay(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name().trim() || busy() || shortError()) return;
    setBusy(true);
    const p = await createProject({ name: name().trim(), brief: brief().trim(), stage: stage(), short: short(), color: color() });
    setBusy(false);
    if (!p) return;
    close();
    openProject(p.id, stage() === "spark" ? "about" : "work");
  };
  return (
    <Modal onClose={close} label="New project" class="create">
      <form onSubmit={submit}>
        <h2>{stage() === "spark" ? "Capture an idea" : "New project"}</h2>
        <input ref={input} placeholder="Name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        <textarea rows={4} placeholder="What is it, and why? (the brief every agent reads)" value={brief()} onInput={(e) => setBrief(e.currentTarget.value)} />
        <BadgeEditor short={short()} color={color()} name={name() || "New project"} error={shortError()} onShort={setTypedShort} onColor={setColor} />
        <div class="row-fields">
          <select aria-label="Stage" value={stage()} onChange={(e) => setStage(e.currentTarget.value as Stage)}>
            <For each={["spark", "exploring", "building"] as Stage[]}>{(s) => <option value={s}>{STAGE_LABEL[s]}</option>}</For>
          </select>
          <span class="muted small">{STAGE_HINT[stage()]}</span>
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={!name().trim() || busy() || !!shortError()}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Move a project to a stage, asking for what that stage needs. */
export function StageDialog(props: { projectId: string; stage: Stage }) {
  const p = () => db.projects[props.projectId] as Project | undefined;
  const [stage, setStage] = createSignal<Stage>(() => props.stage);
  const [note, setNote] = createSignal(() => p()?.stageNote ?? "");
  const [wake, setWake] = createSignal(() => p()?.wakeOn ?? "");
  const close = () => setOverlay(null);
  const ask = () =>
    stage() === "abandoned"
      ? "Why let it go? Future you reads this before reviving it."
      : stage() === "paused"
        ? "What is it waiting for? Give a wake date, a condition, or both."
        : stage() === "retired"
          ? "What did it end as? (optional)"
          : "Note (optional)";
  const submit = (e: Event) => {
    e.preventDefault();
    const cur = p();
    if (!cur) return;
    const r = updateProject(
      cur.id,
      { stage: stage(), stageNote: note().trim(), wakeOn: stage() === "paused" ? wake() || null : null },
      `${cur.name} → ${STAGE_LABEL[stage()]}`,
    );
    if (r) close();
  };
  return (
    <Modal onClose={close} label="Change stage" class="create">
      <form onSubmit={submit}>
        <h2>{p()?.name}</h2>
        <div class="stagepick" role="radiogroup" aria-label="Stage" onKeyDown={(e) => arrowKeys(e, "[role=radio]")}>
          <For each={STAGES}>
            {(s) => (
              <button type="button" role="radio" tabindex={stage() === s ? "0" : "-1"} aria-checked={stage() === s ? "true" : "false"} class={{ ghost: true, on: stage() === s }} onClick={() => setStage(s)}>
                <span class={`stage sg-${s}`}>{STAGE_LABEL[s]}</span>
              </button>
            )}
          </For>
        </div>
        <p class="muted small">{STAGE_HINT[stage()]}</p>
        <label class="field block">
          <span>{ask()}</span>
          <textarea rows={3} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
        </label>
        <Show when={stage() === "paused"}>
          <label class="field">
            <span>Wake on</span>
            <input type="date" value={wake()} onInput={(e) => setWake(e.currentTarget.value)} />
          </label>
        </Show>
        <div class="row-fields">
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit">Move to {STAGE_LABEL[stage()]}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Closing a task whose Done-when checks lack evidence: close anyway, mute, or go add evidence. */
export function DoneWarning(props: { issueId: string; patch: IssuePatch; undo?: string | false }) {
  const issue = () => db.issues[props.issueId];
  const unmet = () => {
    const i = issue();
    return i ? unmetChecks({ doneWhen: props.patch.doneWhen ?? i.doneWhen }) : [];
  };
  const close = () => setOverlay(null);
  const done = (mute: boolean) => {
    const i = issue();
    close();
    if (!i) return;
    if (mute) updateProject(i.projectId, { checkWarnings: false });
    updateIssue(i.id, props.patch, { undo: props.undo, confirmed: true });
  };
  return (
    <Modal onClose={close} label="Close with unmet checks" class="create">
      <form onSubmit={(e) => (e.preventDefault(), done(false))}>
        <h2>
          Close {issue()?.key} without evidence for {unmet().length} check{unmet().length === 1 ? "" : "s"}?
        </h2>
        <ul class="unmet">
          <For each={unmet()}>{(c) => <li>○ {c.text}</li>}</For>
        </ul>
        <div class="row-fields">
          <button type="button" class="ghost" onClick={() => (close(), openIssue(props.issueId))}>
            Add evidence
          </button>
          <span class="spacer" />
          <button type="button" class="ghost" title={`Stop asking for ${db.projects[issue()?.projectId ?? ""]?.name}; turn it back on in the Project tab`} onClick={() => done(true)}>
            Close, and don't ask again for this project
          </button>
          <button type="submit">Close anyway</button>
        </div>
      </form>
    </Modal>
  );
}

/** Dropping a task needs a reason or the task that replaces it. */
export function DropDialog(props: { issueId: string; patch: IssuePatch; undo?: string | false }) {
  const issue = () => db.issues[props.issueId];
  const [why, setWhy] = createSignal("");
  const [key, setKey] = createSignal("");
  let input!: HTMLTextAreaElement;
  onSettled(() => input.focus());
  // This project's open tasks first: the likeliest successors.
  const others = () => {
    const i = issue();
    const rank = (x: Issue) => (x.projectId === i?.projectId ? 0 : 2) + (isOpen(x.status) ? 0 : 1);
    return Object.values(db.issues)
      .filter((x) => x.id !== props.issueId)
      .sort((a, b) => rank(a) - rank(b) || a.rank - b.rank);
  };
  const successor = () => others().find((x) => x.key === key().trim().toUpperCase());
  const unknown = () => !!key().trim() && !successor();
  const ready = () => !unknown() && (!!why().trim() || !!successor());
  const close = () => setOverlay(null);
  const submit = (e: Event) => {
    e.preventDefault();
    const i = issue();
    if (!i || !ready()) return;
    const patch = { ...props.patch, resolution: why().trim(), supersededBy: successor()?.id ?? null };
    close();
    updateIssue(i.id, patch, { undo: props.undo });
  };
  return (
    <Modal onClose={close} label="Drop task" class="create">
      <form onSubmit={submit}>
        <h2>Drop {issue()?.key}?</h2>
        <p class="muted">{issue()?.summary}</p>
        <label class="field block">
          <span>Why?</span>
          <textarea
            ref={input}
            rows={3}
            maxlength={2000}
            placeholder="So nobody picks it up again by mistake"
            value={why()}
            onInput={(e) => setWhy(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && submit(e)}
          />
        </label>
        <label class="field block">
          <span>Or the task that replaces it</span>
          <input list="successors" placeholder="KEY-12, or search by name" value={key()} aria-invalid={unknown() ? "true" : "false"} onInput={(e) => setKey(e.currentTarget.value)} />
        </label>
        <datalist id="successors">
          <For each={others()}>{(x) => <option value={x.key}>{x.summary}</option>}</For>
        </datalist>
        <Show when={successor()}>{(s) => <p class="muted small">{s().summary}</p>}</Show>
        <Show when={unknown()}>
          <p class="muted small">No task with that key</p>
        </Show>
        <div class="row-fields">
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={!ready()}>
            Drop
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Undo or redo would change something that isn't on screen: say where, then go there. */
export function OffScreenWarning(props: Omit<Extract<Overlay, { kind: "offScreen" }>, "kind">) {
  let ok!: HTMLButtonElement;
  onSettled(() => ok.focus());
  const name = () => db.projects[props.projectId]?.name;
  const verb = () => (props.action === "undo" ? "Undo" : "Redo");
  const close = () => setOverlay(null);
  const confirm = () => {
    const proceed = props.proceed;
    close();
    proceed();
  };
  return (
    <Modal onClose={close} label={`${verb()} in another project`} class="create">
      <form onSubmit={(e) => (e.preventDefault(), confirm())}>
        <h2>
          {verb()} a change in {name()}?
        </h2>
        <p>
          <b>{props.label}</b>
          <Show when={props.issueId ? db.issues[props.issueId] : undefined}>{(i) => <span class="muted"> · {i().summary}</span>}</Show>
        </p>
        <p class="muted">This isn't on screen now. {verb()} opens {name()} so you can see it.</p>
        <div class="row-fields">
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" ref={ok}>
            {verb()} and show {name()}
          </button>
        </div>
      </form>
    </Modal>
  );
}
