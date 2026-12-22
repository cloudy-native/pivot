import { expect, test } from "bun:test";

// theme.ts reads the OS setting on import; bun has no matchMedia.
globalThis.matchMedia ??= (() => ({ matches: false, addEventListener() {} })) as unknown as typeof matchMedia;
const { parseTheme, resolveTheme } = await import("../src/theme");

test("an explicit theme wins over the OS; system follows it", () => {
  expect(resolveTheme("light", true)).toBe("light");
  expect(resolveTheme("dark", false)).toBe("dark");
  expect(resolveTheme("system", true)).toBe("dark");
  expect(resolveTheme("system", false)).toBe("light");
});

test("missing or unknown saved values mean system", () => {
  expect(parseTheme(null)).toBe("system");
  expect(parseTheme("sepia")).toBe("system");
  expect(parseTheme("dark")).toBe("dark");
});
