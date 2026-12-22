/**
 * Undo/redo history. Each entry knows how to revert itself and how to
 * re-apply itself, so it can move back and forth between the two stacks.
 * A fresh change clears the redo stack, as in every editor.
 *
 * Every undo and redo passes through a gate first, so the app can ask before
 * changing something that isn't on screen.
 */

export interface HistoryEntry {
  label: string;
  undo: () => void;
  redo?: () => void;
  /** What the entry changes, so the app can tell whether it is on screen. */
  at?: {
    projectId: string;
    issueId?: string;
    /** A deleted task that comes back on Today, so undoing on Home is in sight. */
    onToday?: boolean;
  };
}

export type HistoryAction = "undo" | "redo";
/** Decides when `proceed` runs: at once, after the user confirms, or never. */
export type Gate = (action: HistoryAction, entry: HistoryEntry, proceed: () => void) => void;

/** What is on screen: the open project, and whether a task or project shows in a list or the panel. */
export interface Screen {
  projectId?: string;
  shows: (at: NonNullable<HistoryEntry["at"]>) => boolean;
}

/** Would this change happen out of sight? Then ask, and go there. */
export const offScreen = (at: HistoryEntry["at"], screen: Screen) =>
  !!at && at.projectId !== screen.projectId && !screen.shows(at);

export function createHistory(notify: (text: string) => void, limit = 50, gate: Gate = (_action, _entry, proceed) => proceed()) {
  const done: HistoryEntry[] = [];
  const undone: HistoryEntry[] = [];

  /** Take an entry off a stack; false if it is no longer there (a stale dialog or toast). */
  const take = (stack: HistoryEntry[], e: HistoryEntry) => {
    const i = stack.lastIndexOf(e);
    if (i >= 0) stack.splice(i, 1);
    return i >= 0;
  };
  const undoEntry = (e: HistoryEntry) => {
    if (!done.includes(e)) return false;
    gate("undo", e, () => {
      if (!take(done, e)) return;
      e.undo();
      // Entries without a redo can be undone but not redone.
      if (e.redo) undone.push(e);
      notify(`Undid: ${e.label}`);
    });
    return true;
  };

  return {
    /** Record a fresh change. Clears anything that could be redone. */
    push(entry: HistoryEntry) {
      done.push(entry);
      if (done.length > limit) done.shift();
      undone.length = 0;
      return entry;
    },
    /** Undo one specific entry (the toast's Undo button), if still undoable. */
    undoEntry,
    undo() {
      const e = done[done.length - 1];
      if (!e) return void notify("Nothing to undo");
      undoEntry(e);
    },
    redo() {
      const e = undone[undone.length - 1];
      if (!e) return void notify("Nothing to redo");
      gate("redo", e, () => {
        if (!take(undone, e)) return;
        e.redo!();
        done.push(e);
        notify(`Redid: ${e.label}`);
      });
    },
    /** Drop an entry that can no longer apply. */
    forget(e: HistoryEntry) {
      take(done, e);
      take(undone, e);
    },
    clear() {
      done.length = 0;
      undone.length = 0;
    },
    get canUndo() {
      return done.length > 0;
    },
    get canRedo() {
      return undone.length > 0;
    },
  };
}

type Keyish = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;
const mod = (e: Keyish) => (e.metaKey || e.ctrlKey) && !e.altKey;

/** ⌘Z / Ctrl+Z. */
export const isUndoKey = (e: Keyish) => mod(e) && !e.shiftKey && e.key.toLowerCase() === "z";

/** ⇧⌘Z / Ctrl+Shift+Z everywhere; Ctrl+Y too off Mac (where ⌘Y is History). */
export function isRedoKey(e: Keyish, mac: boolean) {
  if (!mod(e)) return false;
  const k = e.key.toLowerCase();
  return (e.shiftKey && k === "z") || (!mac && !e.shiftKey && k === "y");
}
