/**
 * Docs clips: a link to a short video around a still. Once it scrolls into view
 * the still becomes the video, which plays while it is on screen. Without this
 * script, or for people who asked for less motion, the still stays and the link
 * opens the video.
 */
const clips = document.querySelectorAll<HTMLAnchorElement>("a.clip");

if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (target instanceof HTMLVideoElement) {
          // Paused by hand stays paused.
          if (!isIntersecting && !target.paused) (target.pause(), (target.dataset.left = "1"));
          else if (isIntersecting && target.dataset.left) (delete target.dataset.left, void target.play().catch(() => {}));
        } else if (isIntersecting) {
          seen.unobserve(target);
          seen.observe(play(target as HTMLAnchorElement));
        }
      }
    },
    { threshold: 0.6 },
  );
  for (const a of clips) seen.observe(a);
}

function play(a: HTMLAnchorElement): HTMLVideoElement {
  const img = a.querySelector("img")!;
  const v = document.createElement("video");
  v.muted = v.loop = v.playsInline = v.controls = true;
  v.width = img.width;
  v.height = img.height;
  v.poster = img.currentSrc || img.src;
  v.setAttribute("aria-label", img.alt);
  v.src = matchMedia("(prefers-color-scheme: dark)").matches ? a.href.replace("-light.mp4", "-dark.mp4") : a.href;
  a.replaceWith(v);
  void v.play().catch(() => {});
  return v;
}
