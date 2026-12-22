/**
 * The hero screenshot's callouts. Pointing at, focusing or tapping one, in the
 * list or on the picture, lights that part of the picture. Wide screens get an
 * arrow to it; narrow ones zoom in on it.
 */
const shot = document.querySelector<HTMLElement>(".shot")!;
const view = shot.querySelector<HTMLElement>(".view")!;
const pan = shot.querySelector<HTMLElement>(".pan")!;
const line = shot.querySelector<SVGPathElement>(".arrow .line")!;
const spots = [...shot.querySelectorAll<HTMLElement>(".spot")];
const buttons = [...shot.querySelectorAll<HTMLButtonElement>(".callouts button")];
const narrow = matchMedia("(max-width: 900px)");
let current = spots.find((s) => s.classList.contains("on"))!.dataset.spot!;

function draw() {
  const spot = spots.find((s) => s.dataset.spot === current)!;
  if (narrow.matches) return zoom(spot);
  const from = buttons.find((b) => b.dataset.spot === current)!.getBoundingClientRect();
  const to = spot.getBoundingClientRect();
  const o = shot.getBoundingClientRect();
  const x1 = from.left - o.left - 4;
  const y1 = from.top - o.top + 23;
  const x2 = to.right - o.left + 7;
  // Straight across where it can be, otherwise to the nearest part of that edge.
  const y2 = Math.min(Math.max(y1, to.top - o.top + 22), to.bottom - o.top - 22);
  const bend = (x1 - x2) / 2;
  line.setAttribute("d", `M${x1} ${y1}C${x1 - bend} ${y1} ${x2 + bend} ${y2} ${x2} ${y2}`);
}

/** Centre the part in the frame. One wider than the frame shows its left end. */
function zoom(spot: HTMLElement) {
  const scale = Math.max(1, Math.min(2, 1000 / view.clientWidth));
  pan.style.setProperty("--zoom", `${scale * 100}%`);
  const shift = (start: number, size: number, frame: number, full: number) => {
    const at = size > frame ? start - 16 : start + size / 2 - frame / 2;
    return `${-Math.max(0, Math.min(at, full - frame))}px`;
  };
  pan.style.setProperty("--tx", shift(spot.offsetLeft, spot.offsetWidth, view.clientWidth, pan.offsetWidth));
  pan.style.setProperty("--ty", shift(spot.offsetTop, spot.offsetHeight, view.clientHeight, pan.offsetHeight));
}

function show(name: string) {
  current = name;
  for (const s of spots) s.classList.toggle("on", s.dataset.spot === name);
  for (const b of buttons) b.dataset.spot === name ? b.setAttribute("aria-current", "true") : b.removeAttribute("aria-current");
  draw();
}

for (const el of [...spots, ...buttons]) {
  const name = el.dataset.spot!;
  // Mouse only: a finger scrolling past also "enters", and shouldn't change anything.
  el.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && !narrow.matches && show(name));
  el.addEventListener("click", () => show(name));
}
for (const b of buttons) b.addEventListener("focus", () => b.matches(":focus-visible") && show(b.dataset.spot!));

shot.classList.add("live");
new ResizeObserver(draw).observe(shot);
