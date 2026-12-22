import { render } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";

const CELLS = 240;

/** A real Solid list to sweep the pointer over. The time shown is measured, from the event to the painted frame. */
function SpeedGrid() {
  const cells = Array.from({ length: CELLS }, () => createSignal(false));
  const [count, setCount] = createSignal(0);
  const [ms, setMs] = createSignal<number>();
  let timing = false;
  const measure = (since: number) => {
    if (timing) return;
    timing = true;
    // A task queued from a frame callback runs once that frame has been produced.
    requestAnimationFrame(() =>
      setTimeout(() => {
        timing = false;
        setMs(Math.max(1, Math.round(performance.now() - since)));
      }),
    );
  };
  const flip = (e: PointerEvent) => {
    const i = (e.target as HTMLElement).dataset.i;
    if (i === undefined) return;
    cells[+i][1]((v) => !v);
    setCount((n) => n + 1);
    measure(e.timeStamp);
  };
  const flipAll = (e: MouseEvent) => {
    const on = !cells.every(([v]) => v());
    for (const [, set] of cells) set(on);
    setCount((n) => n + CELLS);
    measure(e.timeStamp);
  };
  return (
    <div class="speed">
      <div class="cells" aria-hidden="true" onPointerOver={(e) => e.pointerType === "mouse" && flip(e)} onPointerDown={(e) => e.pointerType !== "mouse" && flip(e)}>
        <For each={cells}>{([on], i) => <i data-i={i()} class={{ on: on() }} />}</For>
      </div>
      <div class="readout">
        <Show when={ms()} fallback={<span>Sweep or tap the squares.</span>}>
          <span>
            <b>{count().toLocaleString()}</b> changes. The last was on screen in <b>{ms()} ms</b>.
          </span>
        </Show>
        <button onClick={flipAll}>Flip all {CELLS}</button>
      </div>
    </div>
  );
}

const slot = document.getElementById("speed")!;
slot.textContent = "";
render(() => <SpeedGrid />, slot);
