import { describe, expect, test } from "bun:test";
import { placeIn, rankBetween } from "../src/app/order";

const list = [
  { id: "a", rank: 1000 },
  { id: "b", rank: 2000 },
  { id: "c", rank: 3000 },
];

describe("rankBetween", () => {
  test("between, before the first, after the last", () => {
    expect(rankBetween(1000, 2000)).toBe(1500);
    expect(rankBetween(undefined, 1000)).toBe(0);
    expect(rankBetween(3000)).toBe(4000);
  });
});

describe("placeIn", () => {
  test("dropping in place is not a move", () => {
    expect(placeIn(list, "b", "c").moved).toBe(false);
    expect(placeIn(list, "c", null).moved).toBe(false);
    expect(placeIn(list, "a", "b").moved).toBe(false);
  });
  test("reorders within the list", () => {
    expect(placeIn(list, "c", "a")).toEqual({ rank: 0, moved: true });
    expect(placeIn(list, "a", null)).toEqual({ rank: 4000, moved: true });
    expect(placeIn(list, "a", "c")).toEqual({ rank: 2500, moved: true });
  });
  test("an item from another list lands where dropped", () => {
    expect(placeIn(list, "x", "b")).toEqual({ rank: 1500, moved: true });
    expect(placeIn(list, "x", null)).toEqual({ rank: 4000, moved: true });
    expect(placeIn([], "x", null).moved).toBe(true);
  });
});
