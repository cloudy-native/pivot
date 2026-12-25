/**
 * The home page's film: a link to the video around its poster. Pressing it
 * plays the video in place, with sound. Nothing of the video loads before
 * that. Without this script the link opens the video.
 */
document.querySelector<HTMLAnchorElement>("a.film")?.addEventListener("click", function (e) {
  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  const img = this.querySelector("img")!;
  const v = document.createElement("video");
  v.className = "film";
  v.controls = v.playsInline = true;
  v.width = img.width;
  v.height = img.height;
  v.poster = img.currentSrc || img.src;
  v.setAttribute("aria-label", "A day with Stephen");
  v.src = this.href;
  this.replaceWith(v);
  v.focus();
  void v.play().catch(() => {});
});
