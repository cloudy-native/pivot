import { createSignal, For, snapshot } from "solid-js";
import { buildExport, type ExportKind } from "../data/export";
import type { Project, User } from "../data/types";
import { Icon } from "./bits";
import { db, repo, toast } from "./store";

/** Build the file and hand it to the browser to save. */
export async function runExport(kind: ExportKind, project?: Project) {
  try {
    const users = Object.values(snapshot(db.users)) as User[];
    const f = await buildExport(repo, kind, { project: project && { id: project.id, key: project.key }, users });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([f.text], { type: `${f.type};charset=utf-8` }));
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    toast(`Saved ${f.name}`);
  } catch (e) {
    toast(`Couldn't export: ${e instanceof Error ? e.message : e}`, undefined, true);
  }
}

const KINDS: [ExportKind, string][] = [
  ["json", "Everything (JSON)"],
  ["tasks", "Tasks (CSV)"],
  ["history", "History (CSV)"],
];

export function ExportButtons(props: { project?: Project }) {
  const [busy, setBusy] = createSignal<ExportKind | null>(null);
  const run = async (kind: ExportKind) => {
    setBusy(kind);
    await runExport(kind, props.project);
    setBusy(null);
  };
  return (
    <div class="inlineform">
      <For each={KINDS.filter(([k]) => k !== "history" || repo.history)}>
        {([kind, label]) => (
          <button class="ghost" disabled={!!busy()} onClick={() => run(kind)}>
            <Icon name="import" /> {busy() === kind ? "Exporting…" : label}
          </button>
        )}
      </For>
    </div>
  );
}
