import { expect, test } from "bun:test";

// The browser fetches this file by name, so nothing else notices when it is missing.
const code = await Bun.file(new URL("../public/sw.js", import.meta.url)).text();

function worker(tabs: { postMessage(m: unknown): void; focus(): Promise<void> }[] = []) {
  const on: Record<string, (e: unknown) => void> = {};
  const shown: { title: string; options: { body: string; tag: string; data: { task: string } } }[] = [];
  const opened: string[] = [];
  const self = {
    addEventListener: (name: string, f: (e: unknown) => void) => (on[name] = f),
    skipWaiting: () => {},
    registration: { showNotification: async (title: string, options: never) => void shown.push({ title, options }) },
    clients: { claim: async () => {}, matchAll: async () => tabs, openWindow: async (url: string) => void opened.push(url) },
  };
  new Function("self", code)(self);
  const fire = async (name: string, e: object) => {
    let work: Promise<unknown> | undefined;
    on[name]({ ...e, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };
  return { fire, shown, opened };
}
const press = (task: string) => ({ notification: { close() {}, data: { task } } });

test("a push shows its step", async () => {
  const w = worker();
  await w.fire("push", { data: { json: () => ({ title: "TIDE-1 needs you", body: "Try it", task: "abc" }) } });
  expect(w.shown[0]).toMatchObject({ title: "TIDE-1 needs you", options: { body: "Try it", tag: "abc", data: { task: "abc" } } });
});

test("a push that can't be read still shows something", async () => {
  const w = worker();
  await w.fire("push", { data: { json: () => JSON.parse("{") } });
  await w.fire("push", { data: null });
  expect(w.shown.map((n) => n.title)).toEqual(["Stephen", "Stephen"]);
});

test("pressing it opens the task, in Stephen if it is open", async () => {
  const closed = worker();
  await closed.fire("notificationclick", press("abc"));
  await closed.fire("notificationclick", press(""));
  expect(closed.opened).toEqual(["/?task=abc", "/"]);

  const heard: unknown[] = [];
  let focused = 0;
  const open = worker([{ postMessage: (m) => heard.push(m), focus: async () => void focused++ }]);
  await open.fire("notificationclick", press("abc"));
  expect([heard, focused, open.opened]).toEqual([[{ openTask: "abc" }], 1, []]);
});
