/**
 * Undo/redo history. Each entry knows how to revert itself and how to
 * re-apply itself, so it can move back and forth between the two stacks.
 * A fresh change clears the redo stack, as in every editor.
 */

export interface HistoryEntry {
  label: string;
  undo: () => void;
  redo?: () => void;
}

export function createHistory(notify: (text: string) => void, limit = 50) {
  const done: HistoryEntry[] = [];
  const undone: HistoryEntry[] = [];

  const undoEntry = (e: HistoryEntry) => {
    const i = done.lastIndexOf(e);
    if (i < 0) return false;
    done.splice(i, 1);
    e.undo();
    // Entries without a redo can be undone but not redone.
    if (e.redo) undone.push(e);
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
      notify(`Undid: ${e.label}`);
    },
    redo() {
      const e = undone.pop();
      if (!e) return void notify("Nothing to redo");
      e.redo!();
      done.push(e);
      notify(`Redid: ${e.label}`);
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
