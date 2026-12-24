/**
 * Times changes in a running Stephen, for docs/speed.md and the website's home page. Paste it into the console of a signed-in
 * tab (or run it with an automated browser), then:
 *
 *   speed.arm("status", () => document.querySelector(".row .lozenge").textContent === "Doing", { on: "keydown" })
 *   // press the key that makes the change
 *   speed.runs
 *
 * screen: from the browser's own time for the key press, click or input to the end of the first frame that shows the change.
 * saved:  from the same press until the answer to the save has arrived: network, Lambda and database.
 */
(() => {
  const runs = [];
  let armed = null;
  const KINDS = ["keydown", "click", "change", "input"];
  const start = (e) => {
    if (!armed || armed.t0 !== null || !e.isTrusted) return;
    if (armed.on && e.type !== armed.on) return;
    armed.t0 = e.timeStamp;
  };
  const look = () => {
    const a = armed;
    if (!a || a.t0 === null || a.seen || !a.shows()) return;
    a.seen = true;
    // A task queued from a frame callback runs once that frame has been produced.
    requestAnimationFrame(() => {
      const c = new MessageChannel();
      c.port1.onmessage = () => {
        a.run.screen = performance.now() - a.t0;
        armed = null;
      };
      c.port2.postMessage(0);
    });
  };
  for (const t of KINDS) {
    addEventListener(t, start, true);
    addEventListener(t, () => queueMicrotask(look));
  }
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  new PerformanceObserver((list) => {
    for (const r of list.getEntries()) {
      const run = runs.find((x) => x.saved === null && r.startTime >= x.t0 && r.name.includes(x.path));
      if (run) Object.assign(run, { saved: r.responseEnd - run.t0, request: r.responseEnd - r.startTime, status: r.responseStatus });
    }
  }).observe({ type: "resource" });
  window.speed = {
    runs,
    /** Time the next `on` event until `shows()` is true and painted. `path` is part of the address the save goes to. */
    arm(name, shows, { path = "/api/", on } = {}) {
      const run = { name, path, screen: null, saved: null, t0: Infinity };
      runs.push(run);
      armed = {
        shows, on, run, seen: false,
        get t0() { return run.t0 === Infinity ? null : run.t0; },
        set t0(v) { run.t0 = v; },
      };
    },
  };
})();
