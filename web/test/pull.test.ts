import { beforeEach, expect, test } from "bun:test";
import { followPull, PULL_AT } from "../src/app/pull";

const pane = { scrollTop: 0 } as HTMLElement;
let root: EventTarget;
let atTop: boolean;
let busy: boolean;
let pulls: (number | null)[];
let refreshed: number;

beforeEach(() => {
  root = new EventTarget();
  atTop = true;
  busy = false;
  pulls = [];
  refreshed = 0;
  followPull(root as HTMLElement, {
    pane: () => (atTop ? pane : null),
    busy: () => busy,
    onPull: (at) => pulls.push(at && at.px),
    onRefresh: () => refreshed++,
  });
});

/** Send a touch; true if the page was kept from scrolling. */
function touch(type: string, points: [number, number][], at = 0, cancelable = true) {
  const e = new Event(type, { cancelable });
  Object.defineProperty(e, "timeStamp", { value: at });
  Object.assign(e, { touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
  root.dispatchEvent(e);
  return e.defaultPrevented;
}
const drag = (to: [number, number], at = 50, cancelable = true) => {
  touch("touchstart", [[100, 100]]);
  const held = touch("touchmove", [to], at, cancelable);
  touch("touchend", []);
  return held;
};

test("a long enough pull refreshes, a short one doesn't", () => {
  expect(drag([100, 100 + PULL_AT - 1])).toBe(true);
  expect(refreshed).toBe(0);
  drag([100, 100 + PULL_AT]);
  expect(refreshed).toBe(1);
  expect(pulls).toEqual([PULL_AT - 1, null, PULL_AT, null]);
});

test("pushing back up before letting go takes it back", () => {
  touch("touchstart", [[100, 100]]);
  touch("touchmove", [[100, 300]], 50);
  touch("touchmove", [[100, 90]], 90);
  touch("touchend", []);
  expect(refreshed).toBe(0);
});

test("scrolling is left alone", () => {
  expect(drag([100, 20])).toBe(false); // the usual way
  expect(drag([300, 250])).toBe(false); // sideways
  atTop = false;
  expect(drag([100, 400])).toBe(false); // in the middle of the page
  atTop = true;
  expect(drag([100, 400], 50, false)).toBe(false); // already scrolling
  expect(refreshed).toBe(0);
});

test("a touch that starts as a scroll never turns into a pull", () => {
  touch("touchstart", [[100, 100]]);
  touch("touchmove", [[100, 80]], 50);
  expect(touch("touchmove", [[100, 400]], 90)).toBe(false);
  touch("touchend", []);
  expect(refreshed).toBe(0);
});

test("not while typing, after a long press, or with two fingers", () => {
  busy = true;
  drag([100, 400]);
  busy = false;
  drag([100, 400], 600);
  touch("touchstart", [[100, 100]]);
  touch("touchmove", [[100, 400]], 50);
  touch("touchstart", [[100, 400], [200, 400]], 60);
  touch("touchend", []);
  expect(refreshed).toBe(0);
});
