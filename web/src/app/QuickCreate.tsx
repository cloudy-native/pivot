import { createSignal, For, onSettled } from "solid-js";
import type { IssueType } from "../data/types";
import { Modal } from "./bits";
import { activeSprint, createIssue, db, epics, openSprints, setCursor, setOverlay, view } from "./store";

/** Jira-style quick create: C opens, ⏎ creates, "create another" keeps it open. */
export function QuickCreate(props: { sprintId?: string | null }) {
  const [summary, setSummary] = createSignal("");
  const [type, setType] = createSignal<IssueType>("story");
  const [sprintId, setSprintId] = createSignal<string>(() =>
    props.sprintId !== undefined ? (props.sprintId ?? "") : view() === "board" ? (activeSprint()?.id ?? "") : "",
  );
  const [epicId, setEpicId] = createSignal("");
  const [mine, setMine] = createSignal(false);
  const [another, setAnother] = createSignal(false);
  let input!: HTMLInputElement;
  onSettled(() => input.focus());

  const close = () => setOverlay(null);
  const submit = (e: Event) => {
    e.preventDefault();
    const s = summary().trim();
    if (!s) return;
    const sid = sprintId() || null;
    const created = createIssue({
      summary: s,
      type: type(),
      sprintId: sid,
      epicId: epicId() || null,
      assigneeId: mine() ? db.me : null,
      status: "todo",
      rank: Date.now(),
    });
    setCursor(created.id);
    if (another()) {
      setSummary("");
      input.focus();
    } else close();
  };

  return (
    <Modal onClose={close} label="Create issue" class="create">
      <form onSubmit={submit}>
        <h2>Create issue</h2>
        <div class="row-fields">
          <select value={type()} onChange={(e) => setType(e.currentTarget.value as IssueType)}>
            <option value="story">Story</option>
            <option value="task">Task</option>
            <option value="bug">Bug</option>
            <option value="epic">Epic</option>
          </select>
          <select value={sprintId()} onChange={(e) => setSprintId(e.currentTarget.value)}>
            <option value="">Backlog</option>
            <For each={openSprints()}>{(s) => <option value={s.id}>{s.name}</option>}</For>
          </select>
          <select value={epicId()} onChange={(e) => setEpicId(e.currentTarget.value)}>
            <option value="">No epic</option>
            <For each={epics()}>{(ep) => <option value={ep.id}>{ep.summary}</option>}</For>
          </select>
        </div>
        <input
          ref={input}
          placeholder="What needs to be done?"
          value={summary()}
          onInput={(e) => setSummary(e.currentTarget.value)}
        />
        <div class="row-fields">
          <label class="check">
            <input type="checkbox" checked={mine()} onChange={(e) => setMine(e.currentTarget.checked)} /> Assign to me
          </label>
          <label class="check">
            <input type="checkbox" checked={another()} onChange={(e) => setAnother(e.currentTarget.checked)} /> Create
            another
          </label>
          <span class="spacer" />
          <button type="button" class="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={!summary().trim()}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}
