import { expect, test } from "bun:test";
import { GROUPS, PRICES, PRODUCTS, SOURCES } from "./compare";

const rows = GROUPS.flatMap((g) => g.rows);

test("every row marks every product, and says how a half is half", () => {
  for (const { feature, marks, note = "" } of rows) {
    expect(marks, feature).toMatch(new RegExp(`^[ypns?]{${PRODUCTS.length}}$`));
    PRODUCTS.forEach((p, i) => marks[i] === "p" && expect(note, `${feature}: ${p}`).toContain(p));
  }
});

test("every product has a price, and every rival its sources", () => {
  expect(PRICES.map((p) => p.product)).toEqual([...PRODUCTS]);
  expect(SOURCES.map((s) => s.product)).toEqual(PRODUCTS.slice(1));
});
