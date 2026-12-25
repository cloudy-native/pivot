import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { gateSaid, gateWords, lines, nextGate, type WaitState } from "../data/gates";
import type { Issue } from "../data/types";
import { db } from "./store";
import "./gates.css";

/*
 * What a task waits for, drawn. The shapes and colours are the River's
 * (docs/design/app.md, Shapes and colours): solid is done, dashed is still to come,
 * a ring is running, orange is you, a red cross failed.
 */

/** Starts and ends at the edge of the dot, whose middle is see-through. */
const Line = (props: { d: string; state: WaitState; width: number }) => (
  <path class={`gl g-${props.state}`} d={props.d} stroke-width={props.width} stroke-dasharray={props.state === "in" ? undefined : `${props.width * 2} ${props.width * 1.4}`} />
);

const Dot = (props: { x: number; y: number; r: number; state: WaitState }) => (
  <g class={`gd g-${props.state}`}>
    <Show
      when={props.state !== "failed"}
      fallback={<path d={`M${props.x - props.r * 0.8} ${props.y - props.r * 0.8}l${props.r * 1.6} ${props.r * 1.6}m0 ${-props.r * 1.6}l${-props.r * 1.6} ${props.r * 1.6}`} stroke-width={props.r * 0.6} />}
    >
      <circle class={{ full: props.state === "in" }} cx={props.x} cy={props.y} r={props.r} stroke-width={props.r * 0.45} />
    </Show>
    <Show when={props.state === "now" || props.state === "you"}>
      <circle class="full core" cx={props.x} cy={props.y} r={props.r * 0.42} />
    </Show>
  </g>
);

/** What opens: an arrow to start, a ring to close. Full once everything is in. */
const Opens = (props: { to: "start" | "close"; x: number; y: number; r: number; open: boolean }) => {
  const at = () => ({ x: props.x, y: props.y, r: props.r });
  return (
    <g class={{ go: true, open: props.open }} stroke-width={props.r * 0.32}>
      <Show when={props.to === "start"} fallback={<circle cx={props.x} cy={props.y} r={props.r} />}>
        <path d={`M${at().x - at().r * 0.7} ${at().y - at().r}L${at().x + at().r} ${at().y}L${at().x - at().r * 0.7} ${at().y + at().r}Z`} />
      </Show>
      <Show when={props.to === "close" && props.open}>
        <path class="tick" d={`M${at().x - at().r * 0.45} ${at().y}l${at().r * 0.33} ${at().r * 0.38}L${at().x + at().r * 0.48} ${at().y - at().r * 0.38}`} />
      </Show>
    </g>
  );
};

const H = 24;
const Y = H / 2;

/** The gate a task is at, in a row or on a card. Tasks flow in from elsewhere; a task's own checks fork from it and join again. */
export function GateMark(props: { issue: Issue }) {
  const gate = createMemo(() => nextGate(props.issue, db));
  return (
    <Show when={gate()}>
      {(g) => {
        const words = () => gateWords(g());
        const fork = () => g().to === "close";
        const end = () => (fork() ? 31 : 25);
        const dots = () => {
          const l = lines(g());
          const gap = l.length > 1 ? Math.min(8, 17 / (l.length - 1)) : 0;
          return l.map((state, k) => ({ state, x: fork() ? 17 : 4, y: Y + (k - (l.length - 1) / 2) * gap, r: l.length > 3 ? 2.2 : 2.8 }));
        };
        return (
          <span class="gate" role="img" aria-label={gateSaid(g())} title={gateSaid(g())}>
            <span class={["gatewords", words().tone]}>{words().text}</span>
            <svg width={fork() ? 46 : 40} height={H} aria-hidden="true">
              <For each={dots()} keyed={false}>
                {(p) => (
                  <>
                    <Show when={fork()}>
                      <Line state={p().state} width={1.5} d={`M0 ${Y}C8 ${Y} 6 ${p().y} ${p().x - p().r} ${p().y}`} />
                    </Show>
                    <Line state={p().state} width={1.5} d={`M${p().x + p().r} ${p().y}C${p().x + 9} ${p().y} ${end() - 7} ${Y} ${end()} ${Y}`} />
                    <Dot x={p().x} y={p().y} r={p().r} state={p().state} />
                  </>
                )}
              </For>
              <Opens to={g().to} x={fork() ? 38 : 31} y={Y} r={fork() ? 6 : 5.5} open={g().items.every((x) => x.state === "in")} />
            </svg>
          </span>
        );
      }}
    </Show>
  );
}

/** The same gate beside a list in the open task: a line from each row to what they open. */
export function GateJoin(props: { to: "start" | "close"; states: WaitState[]; open: boolean; list: () => HTMLElement }) {
  const [rows, setRows] = createSignal<{ mid: number[]; height: number }>({ mid: [], height: 0 });
  onSettled(() => {
    const list = props.list();
    const measure = () => {
      const top = list.getBoundingClientRect().top;
      setRows({
        height: list.offsetHeight,
        mid: [...list.children].map((li) => {
          const r = li.getBoundingClientRect();
          return r.top - top + r.height / 2;
        }),
      });
    };
    const watch = new ResizeObserver(measure);
    watch.observe(list);
    return () => watch.disconnect();
  });
  const at = () => rows().height / 2;
  const dots = () => props.states.flatMap((state, k) => (rows().mid[k] === undefined ? [] : [{ state, y: rows().mid[k] }]));
  return (
    <svg class="gatejoin" width="64" height={rows().height} aria-hidden="true">
      <For each={dots()} keyed={false}>
        {(p) => (
          <>
            <Line state={p().state} width={2.5} d={`M15 ${p().y}C32 ${p().y} 24 ${at()} 42 ${at()}`} />
            <Dot x={8} y={p().y} r={5.5} state={p().state} />
          </>
        )}
      </For>
      <Opens to={props.to} x={52} y={at()} r={9} open={props.open} />
    </svg>
  );
}

/** What the shapes mean, under a list that has some. */
export function GateKey() {
  const KEY: [WaitState, string][] = [["not", "not yet"], ["now", "under way"], ["you", "needs you"], ["failed", "failed"], ["in", "in"]];
  return (
    <p class="gatekey muted small">
      <For each={KEY}>
        {([state, text]) => (
          <span>
            <svg width="14" height="14" aria-hidden="true">
              <Dot x={7} y={7} r={5} state={state} />
            </svg>
            {text}
          </span>
        )}
      </For>
    </p>
  );
}
/** Whether any of these tasks waits for something. */
export const anyGate = (items: Issue[]) => items.some((i) => nextGate(i, db));
