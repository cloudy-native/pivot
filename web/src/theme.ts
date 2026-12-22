import { createSignal } from "solid-js";

/**
 * Light, dark or follow the system, remembered per device. The resolved theme
 * goes on <html data-theme>, which sets color-scheme at the root only. The
 * inline script in index.html does the same before first paint; keep the key
 * and the rule in step.
 */
export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];
export type Resolved = "light" | "dark";

export const THEME_KEY = "pivot.theme";

export const parseTheme = (v: string | null): Theme => (v === "light" || v === "dark" ? v : "system");
export const resolveTheme = (t: Theme, systemDark: boolean): Resolved => (t === "system" ? (systemDark ? "dark" : "light") : t);

const system = matchMedia("(prefers-color-scheme: dark)");
/** Storage can be blocked; the choice then lasts until the page closes. */
const read = () => {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY));
  } catch {
    return "system";
  }
};

let choice: Theme = read();
const [theme, setThemeRaw] = createSignal<Theme>(choice);
const [resolved, setResolved] = createSignal<Resolved>(resolveTheme(choice, system.matches));
/** What the user picked, and the theme it gives right now. */
export { resolved as resolvedTheme, theme };

function apply(t: Theme) {
  choice = t;
  const r = resolveTheme(t, system.matches);
  document.documentElement.dataset.theme = r;
  setThemeRaw(t);
  setResolved(r);
}

export function setTheme(t: Theme) {
  apply(t);
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {
    // Not remembered, still applied.
  }
}

/** Call once at start: applies the saved choice and follows the OS and other tabs. */
export function initTheme() {
  apply(choice);
  system.addEventListener("change", () => apply(choice));
  addEventListener("storage", (e) => {
    if (e.key === THEME_KEY || e.key === null) apply(read());
  });
}
