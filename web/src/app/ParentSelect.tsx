import { For } from "solid-js";
import type { IssueType } from "../data/types";
import { childrenOf, db, epics } from "./store";

/** <option>s for a parent picker: epics, or stories grouped by epic. */
export function ParentOptions(props: { want: IssueType }) {
  const orphanStories = () =>
    Object.values(db.issues)
      .filter((i) => i.type === "story" && !i.parentId)
      .sort((a, b) => a.rank - b.rank);
  return (
    <>
      {props.want === "epic" ? (
        <For each={epics()}>{(e) => <option value={e.id}>{e.summary}</option>}</For>
      ) : (
        <>
          <For each={epics()}>
            {(e) => (
              <optgroup label={e.summary}>
                <For each={childrenOf(e.id).filter((s) => s.type === "story")}>
                  {(s) => (
                    <option value={s.id}>
                      {s.key} {s.summary}
                    </option>
                  )}
                </For>
              </optgroup>
            )}
          </For>
          <optgroup label="No epic">
            <For each={orphanStories()}>
              {(s) => (
                <option value={s.id}>
                  {s.key} {s.summary}
                </option>
              )}
            </For>
          </optgroup>
        </>
      )}
    </>
  );
}
