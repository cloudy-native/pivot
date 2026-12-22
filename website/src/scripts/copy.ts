/** Adds a copy button to every code block. */
for (const pre of document.querySelectorAll("pre")) {
  const wrap = document.createElement("div");
  wrap.className = "copyblock";
  pre.replaceWith(wrap);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copybtn";
  button.textContent = "Copy";
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(pre.textContent!.trimEnd());
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = "Copy"), 1500);
  });
  wrap.append(pre, button);
}
