// Theme before first paint, so a saved choice never flashes. Same rule as src/theme.ts.
// Loaded from index.html as a file: the Content-Security-Policy allows no inline script.
(() => {
  let t = null;
  try {
    t = localStorage.getItem("pivot.theme");
  } catch {}
  const dark = t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
