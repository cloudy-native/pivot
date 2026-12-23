import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { startLive } from "../src/data/live";

/** Just enough browser: a document that hides, a window that goes online, sockets that record. */
let visibility: "visible" | "hidden";
let doc: EventTarget;
let win: EventTarget;
let sockets: FakeSocket[];
let calls: string[];
let versions: [number, string | null][];
let news: number;
let version: number;
let up: boolean;
let configured: boolean;
let stop: () => void;

class FakeSocket {
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  sent: string[] = [];
  closed = false;
  constructor(public url: string) {
    sockets.push(this);
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const wait = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await settle();
};
const show = async (v: typeof visibility) => {
  visibility = v;
  doc.dispatchEvent(new Event("visibilitychange"));
  await settle();
};
const start = async () => {
  stop = startLive({
    call: (async (method: string, path: string) => {
      calls.push(`${method} ${path}`);
      if (!up) throw new Error("offline");
      return method === "GET" ? { version } : configured ? { url: "wss://x/live", ticket: `t${calls.length}`, version } : {};
    }) as never,
    onVersion: (v, from) => versions.push([v, from]),
    onGitHub: () => news++,
    socket: (url) => new FakeSocket(url) as never,
  });
  await settle();
};

beforeEach(() => {
  jest.useFakeTimers();
  news = 0;
  [visibility, sockets, calls, versions, version, up, configured] = ["visible", [], [], [], 5, true, true];
  doc = Object.defineProperty(new EventTarget(), "visibilityState", { get: () => visibility });
  win = new EventTarget();
  Object.assign(globalThis, { document: doc, window: win });
});
afterEach(() => {
  stop();
  jest.useRealTimers();
  for (const k of ["document", "window"]) delete (globalThis as Record<string, unknown>)[k];
});

test("connects with a ticket, checks the version once connected, then passes messages on", async () => {
  await start();
  expect(sockets[0].url).toBe("wss://x/live?ticket=t1");
  version = 6; // Changed between the ticket and the connection.
  sockets[0].onopen!();
  await settle();
  sockets[0].onmessage!({ data: '{"v":7,"from":"tab"}' });
  sockets[0].onmessage!({ data: '{"message":"Forbidden"}' });
  sockets[0].onmessage!({ data: "?" });
  expect(versions).toEqual([[5, null], [6, null], [7, "tab"]]);
});

test("a hidden tab goes quiet and catches up when it is back", async () => {
  await start();
  sockets[0].onopen!();
  await settle();
  await show("hidden");
  await wait(61_000);
  expect(sockets[0].closed).toBe(true);
  const n = calls.length;
  await wait(3_600_000);
  expect(calls.length).toBe(n);
  version = 9;
  await show("visible");
  expect(sockets.length).toBe(2);
  expect(versions.at(-1)).toEqual([9, null]);
});

test("a quick look away keeps the connection", async () => {
  await start();
  await show("hidden");
  await wait(5_000);
  await show("visible");
  await wait(120_000);
  expect(sockets.length).toBe(1);
  expect(sockets[0].closed).toBe(false);
});

test("reconnects with growing gaps, at most a minute, and learns the version each time", async () => {
  await start();
  up = false;
  sockets[0].close();
  await wait(10 * 60_000);
  for (let i = 0; i < 60; i++) await wait(1_000);
  const tried = calls.length;
  for (let i = 0; i < 60; i++) await wait(1_000);
  expect(calls.length - tried).toBeGreaterThanOrEqual(1);
  expect(calls.length - tried).toBeLessThanOrEqual(3);
  [up, version] = [true, 12];
  for (let i = 0; i < 60; i++) await wait(1_000);
  expect(versions.at(-1)).toEqual([12, null]);
  expect(sockets.length).toBe(2);
});

test("keeps the connection alive inside API Gateway's 10 minutes", async () => {
  await start();
  sockets[0].onopen!();
  await wait(9 * 60_000);
  expect(sockets[0].sent).toEqual(["ping"]);
});

test("does nothing more on a server without live updates", async () => {
  configured = false;
  await start();
  await show("hidden");
  await show("visible");
  await wait(3_600_000);
  expect(calls).toEqual(["POST /live"]);
  expect(sockets).toEqual([]);
});

test("GitHub's news is passed on, and asked for on coming back, never on a timer", async () => {
  await start();
  sockets[0].onopen?.();
  sockets[0].onmessage?.({ data: '{"github":true}' });
  expect(news).toBe(1);
  expect(versions.filter(([v]) => v !== version)).toEqual([]);
  // API Gateway ends a connection now and then, with nobody at the tab.
  sockets[0].close();
  await wait(60_000);
  expect(sockets.length).toBeGreaterThan(1);
  expect(news).toBe(1);
  await show("hidden");
  await show("visible");
  expect(news).toBe(2);
});
