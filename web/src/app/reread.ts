import { createEffect, untrack } from "solid-js";
import { retrying } from "../data/retry";
import { savedAt } from "./store";

/**
 * Ask the server now, and again whenever something was saved, here or
 * elsewhere. `show` also hears whether it was elsewhere. An older answer never
 * replaces a newer one, and `fail` is told only when there is no answer after
 * a few tries.
 */
export function reread<T>(ask: () => Promise<T>, show: (v: T, live: boolean) => void, opts: { fail?: (e: unknown) => void; unless?: () => boolean } = {}) {
  let turn = 0;
  let had = false;
  createEffect(savedAt, ({ live }) => {
    if (opts.unless && untrack(opts.unless)) return;
    const mine = ++turn;
    (had ? retrying(ask, () => mine === turn) : ask()).then(
      (v) => {
        if (mine !== turn) return;
        const again = had;
        had = true;
        show(v, live && again);
      },
      (e) => void (mine === turn && opts.fail?.(e)),
    );
  });
}
