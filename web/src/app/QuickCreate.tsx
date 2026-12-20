import { createSignal, For, onSettled, Show } from "solid-js";
import { ParentOptions } from "./ParentSelect";
import { PARENT_TYPE } from "../data/hierarchy";
import type { IssueType } from "../data/types";
import { Modal } from "./bits";
import { activeSprint, createIssue, db, openSprints, setCursor, setOverlay, view } from "./store";

/** Jira-style quick create: C opens, ⏎ creates, "create another" keeps it open. */
export function QuickCreate(props: { sprintId?: string | null; parentId?: string | null; type?: IssueType }) {
  const [summary, setSummary] = createSignal("");
  const [type, setTypeRaw] = createSignal<IssueType>(() => props.type ?? "story");
  const [sprintId, setSprintId] = createSignal<string>(() =>
    props.sprintId !== undefined ? (props.sprintId ?? "") : view() === "board" ? (activeSprint()?.id ?? "") : "",
  );
  const [parentId, setParentId] = createSignal(() => props.parentId ?? "");
  // A type change can make the chosen parent the wrong level: drop it.
  const setType = (t: IssueType) => {
    setTypeRaw(t);
    const p = parentId() ? db.issues[parentId()] : undefined;
    if (p && p.type !== PARENT_TYPE[t]) setParentId("");
  };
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
      parentId: parentId() || null,
      assigneeId: mine() ? db.me : null,
      status: "todo",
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
    <Modal onClose={close} label="Create issue" class="create">
      <form onSubmit={submit}>
        <h2>Create issue</h2>
        <input
          ref={input}
          placeholder="What needs to be done?"
          value={summary()}
          onInput={(e) => setSummary(e.currentTarget.value)}
        />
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
          <Show when={PARENT_TYPE[type()]}>
            {(want) => (
              <select value={parentId()} onChange={(e) => setParentId(e.currentTarget.value)} aria-label="Parent">
                <option value="">No parent {want() === "epic" ? "epic" : "story"}</option>
                <ParentOptions want={want()} />
              </select>
            )}
          </Show>
        </div>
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
