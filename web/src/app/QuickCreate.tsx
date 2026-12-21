import { createSignal, For, onSettled, Show } from "solid-js";
import type { IssueType, Project, Stage, Status } from "../data/types";
import { ACTIVE_STAGES, STAGE_HINT, STAGE_LABEL, STAGES } from "../data/types";
import { Modal } from "./bits";
import { createIssue, createProject, db, openProject, projects, projectTracks, setCursor, setOverlay, updateProject } from "./store";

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
  let input!: HTMLInputElement;
  onSettled(() => input.focus());
  const close = () => setOverlay(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name().trim() || busy()) return;
    setBusy(true);
    const p = await createProject({ name: name().trim(), brief: brief().trim(), stage: stage() });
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
        <div class="row-fields">
          <select aria-label="Stage" value={stage()} onChange={(e) => setStage(e.currentTarget.value as Stage)}>
            <For each={["spark", "exploring", "building"] as Stage[]}>{(s) => <option value={s}>{STAGE_LABEL[s]}</option>}</For>
          </select>
          <span class="muted small">{STAGE_HINT[stage()]}</span>
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={!name().trim() || busy()}>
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
        <div class="stagepick" role="radiogroup" aria-label="Stage">
          <For each={STAGES}>
            {(s) => (
              <button type="button" role="radio" aria-checked={stage() === s ? "true" : "false"} class={{ ghost: true, on: stage() === s }} onClick={() => setStage(s)}>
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
