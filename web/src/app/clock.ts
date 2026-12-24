import { createSignal } from "solid-js";

/** The time, for "5 min so far" and "2h ago". It moves on by itself and asks the server nothing. */
const [clock, setClock] = createSignal(Date.now());
export { clock };
const CLOCK_MS = 30_000;

/** Keep the clock going, also right after a sleep. Returns a function that stops. */
export function followClock(): () => void {
  const tick = () => void setClock(Date.now());
  const ticking = setInterval(tick, CLOCK_MS);
  document.addEventListener("visibilitychange", tick);
  return () => {
    clearInterval(ticking);
    document.removeEventListener("visibilitychange", tick);
  };
}
