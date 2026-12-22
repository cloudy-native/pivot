import { describe, expect, test } from "bun:test";
import { createHistory, isRedoKey, isUndoKey, offScreen, type Gate } from "../src/app/history";

/** A counter whose changes go through the history, like the store's mutations. */
function setup() {
  const notes: string[] = [];
  const h = createHistory((t) => notes.push(t), 3);
  let value = 0;
  const set = (to: number, label = `set ${to}`) => {
    const from = value;
    value = to;
    return h.push({ label, undo: () => (value = from), redo: () => (value = to) });
  };
  return { h, notes, set, get: () => value };
}

describe("history", () => {
  test("undo then redo restores the change", () => {
    const { h, set, get, notes } = setup();
    set(1);
    set(2);
    h.undo();
    expect(get()).toBe(1);
    h.redo();
    expect(get()).toBe(2);
    expect(notes).toEqual(["Undid: set 2", "Redid: set 2"]);
  });

  test("redo walks forward through several undos in order", () => {
    const { h, set, get } = setup();
    set(1);
    set(2);
    set(3);
    h.undo();
    h.undo();
    h.undo();
    expect(get()).toBe(0);
    h.redo();
    expect(get()).toBe(1);
    h.redo();
    expect(get()).toBe(2);
    h.undo();
    expect(get()).toBe(1);
    h.redo();
    h.redo();
    expect(get()).toBe(3);
  });

  test("a fresh change clears redo", () => {
    const { h, set, get, notes } = setup();
    set(1);
    h.undo();
    set(5);
    expect(h.canRedo).toBe(false);
    h.redo();
    expect(get()).toBe(5);
    expect(notes.at(-1)).toBe("Nothing to redo");
  });

  test("nothing to undo or redo", () => {
    const { h, notes } = setup();
    h.undo();
    h.redo();
    expect(notes).toEqual(["Nothing to undo", "Nothing to redo"]);
  });

  test("undoing a specific entry (toast button) makes it redoable", () => {
    const { h, set, get } = setup();
    const a = set(1);
    set(2);
    expect(h.undoEntry(a)).toBe(true);
    expect(get()).toBe(0); // reverts a's own change
    expect(h.undoEntry(a)).toBe(false); // already undone
    h.redo();
    expect(get()).toBe(1);
  });

  test("entries without redo can be undone but not redone", () => {
    const { h, notes } = setup();
    let v = 1;
    h.push({ label: "AI intake", undo: () => (v = 0) });
    h.undo();
    expect(v).toBe(0);
    expect(h.canRedo).toBe(false);
    h.redo();
    expect(notes.at(-1)).toBe("Nothing to redo");
  });

  test("history is capped", () => {
    const { h, set, get } = setup();
    for (let i = 1; i <= 5; i++) set(i);
    h.undo();
    h.undo();
    h.undo();
    expect(get()).toBe(2);
    expect(h.canUndo).toBe(false);
  });

  test("clear empties both stacks", () => {
    const { h, set } = setup();
    set(1);
    set(2);
    h.undo();
    h.clear();
    expect(h.canUndo).toBe(false);
    expect(h.canRedo).toBe(false);
  });
});

describe("off-screen changes", () => {
  const at = { projectId: "p1", issueId: "i1" };
  test("asks unless the project is open or the task shows", () => {
    expect(offScreen(at, { projectId: "p1", shows: () => false })).toBe(false);
    expect(offScreen(at, { projectId: "p2", shows: () => false })).toBe(true);
    expect(offScreen(at, { projectId: undefined, shows: () => false })).toBe(true); // Home
    expect(offScreen(at, { projectId: undefined, shows: () => true })).toBe(false);
    expect(offScreen(undefined, { projectId: "p2", shows: () => false })).toBe(false);
  });

  test("nothing changes until the gate proceeds, and cancelling keeps the entry", () => {
    let v = 1;
    let asked: Parameters<Gate>[] = [];
    const h = createHistory(() => {}, 50, (...a) => void asked.push(a));
    const e = h.push({ label: "x", at, undo: () => (v = 0), redo: () => (v = 1) });
    h.undo();
    expect([v, h.canUndo]).toEqual([1, true]); // cancelled: never proceeds
    h.undoEntry(e);
    expect(asked.map(([a]) => a)).toEqual(["undo", "undo"]);
    asked[1][2]();
    asked[0][2](); // a stale dialog does nothing
    expect([v, h.canUndo, h.canRedo]).toEqual([0, false, true]);
    h.redo();
    expect(v).toBe(0);
    asked[2][2]();
    expect([v, h.canUndo, h.canRedo]).toEqual([1, true, false]);
  });
});

const key = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("shortcuts", () => {
  test("Mac: ⌘Z undoes, ⇧⌘Z redoes", () => {
    expect(isUndoKey(key("z", { metaKey: true }))).toBe(true);
    expect(isRedoKey(key("z", { metaKey: true }), true)).toBe(false);
    // With Shift held, browsers report "Z".
    expect(isRedoKey(key("Z", { metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isUndoKey(key("Z", { metaKey: true, shiftKey: true }))).toBe(false);
  });

  test("Mac: ⌘Y is not redo (it's browser History)", () => {
    expect(isRedoKey(key("y", { metaKey: true }), true)).toBe(false);
  });

  test("Windows/Linux: Ctrl+Shift+Z and Ctrl+Y redo", () => {
    expect(isRedoKey(key("Z", { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isRedoKey(key("y", { ctrlKey: true }), false)).toBe(true);
    expect(isUndoKey(key("z", { ctrlKey: true }))).toBe(true);
  });

  test("plain or Alt-modified keys are ignored", () => {
    expect(isRedoKey(key("Z", { shiftKey: true }), true)).toBe(false);
    expect(isRedoKey(key("Z", { metaKey: true, shiftKey: true, altKey: true }), true)).toBe(false);
    expect(isUndoKey(key("z"))).toBe(false);
  });
});
