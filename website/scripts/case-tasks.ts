// The "Your tasks" column of a use case (cases.ts): what waits for what after a
// step, drawn like the gate in the app (web/src/app/Gates.tsx).

/** How something that is waited for stands. The names are those of web/src/data/gates.ts. */
type State = "not" | "now" | "you" | "failed" | "in";
type Status = "Waits" | "Can start" | "Ready" | "Doing" | "Verify" | "Needs you" | "Done" | "Open" | "Closed";
type Task = [key: string, status: Status];
export interface Gate {
  /** The step after which it stands like this, counted from 1. */
  step: number;
  /** What must be in first. */
  items: [name: string, state: State][];
  /** What that opens: the task's start, or its Done. */
  to: "start" | "done";
  task: Task;
  /** The task that waits for this one. */
  next?: Task;
}

const checks = (state: State): Gate["items"] => [["Tests pass", state], ["Chart loads", state]];
const build = (state: State): Gate["items"] => [["TIDE-9", "in"], ["release.yml", state]];
const release = (state: State): Gate["items"] => [["TIDE-9", "in"], ["TIDE-12", "in"], ["TIDE-14", "in"], ["v1.4.0 out", state]];
const fixed = (state: State): Gate["items"] => [["Alert fixed", state]];
const waits: Task = ["TIDE-14", "Waits"];

/** Cases about a pull request alone have none: their tasks hardly move. */
export const TASKS: Record<string, Gate[]> = {
  merge: [
    { step: 2, items: checks("not"), to: "done", task: ["TIDE-12", "Doing"], next: waits },
    { step: 5, items: checks("not"), to: "done", task: ["TIDE-12", "Verify"], next: waits },
    { step: 6, items: checks("in"), to: "done", task: ["TIDE-12", "Verify"], next: waits },
    { step: 8, items: checks("in"), to: "done", task: ["TIDE-12", "Done"], next: ["TIDE-14", "Can start"] },
  ],
  build: [
    { step: 2, items: build("not"), to: "start", task: ["TIDE-12", "Waits"], next: waits },
    { step: 3, items: build("now"), to: "start", task: ["TIDE-12", "Waits"], next: waits },
    { step: 5, items: build("in"), to: "start", task: ["TIDE-12", "Can start"], next: waits },
    { step: 6, items: build("in"), to: "start", task: ["TIDE-12", "Doing"], next: waits },
  ],
  "build-fails": [
    { step: 2, items: build("failed"), to: "start", task: ["TIDE-12", "Needs you"], next: waits },
    { step: 5, items: build("now"), to: "start", task: ["TIDE-12", "Waits"], next: waits },
    { step: 7, items: build("in"), to: "start", task: ["TIDE-12", "Can start"], next: waits },
  ],
  release: [
    { step: 1, items: release("not"), to: "done", task: ["1.4", "Open"] },
    { step: 4, items: release("in"), to: "done", task: ["1.4", "Closed"] },
  ],
  alert: [
    { step: 2, items: fixed("not"), to: "done", task: ["TIDE-15", "Ready"] },
    { step: 3, items: fixed("not"), to: "done", task: ["TIDE-15", "Doing"] },
    { step: 6, items: fixed("in"), to: "done", task: ["TIDE-15", "Done"] },
  ],
};

const INK = "#1b1d21";
const COLOUR: Record<State, string> = { not: "#6b7585", now: "#2f6feb", you: "#b34700", failed: "#c92a2a", in: "#2b8a3e" };
const SAID: Record<State, string> = { not: "not yet", now: "under way", you: "needs you", failed: "failed", in: "in" };
const STATE: Record<Status, State> = {
  Waits: "not", Ready: "not", Open: "not", Doing: "now", Verify: "now", "Needs you": "you", "Can start": "in", Done: "in", Closed: "in",
};
/** A task that can start isn't in yet for whoever waits for it. */
const stands = (s: Status): State => (s === "Can start" ? "not" : STATE[s]);

function dot(x: number, y: number, s: State): string {
  const c = COLOUR[s];
  if (s === "failed") return `<path d="M${x - 4} ${y - 4}l8 8m0-8l-8 8" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round"/>`;
  const core = s === "now" || s === "you" ? `<circle cx="${x}" cy="${y}" r="2.2" fill="${c}"/>` : "";
  return `<circle cx="${x}" cy="${y}" r="5" fill="${s === "in" ? c : "#fff"}" stroke="${c}" stroke-width="2"/>${core}`;
}
const line = (d: string, s: State) => `<path d="${d}" fill="none" stroke="${COLOUR[s]}" stroke-width="2"${s === "in" ? "" : ' stroke-dasharray="4 3"'}/>`;
const colours = (open: boolean) => `fill="${open ? COLOUR.in : "#fff"}" stroke="${open ? COLOUR.in : INK}"`;
const arrow = (x: number, y: number, open: boolean) =>
  `<path d="M${x - 5} ${y - 7}L${x + 7} ${y}L${x - 5} ${y + 7}Z" ${colours(open)} stroke-width="2" stroke-linejoin="round"/>`;
const ring = (x: number, y: number, open: boolean) =>
  `<circle cx="${x}" cy="${y}" r="8" ${colours(open)} stroke-width="2.2"/>` +
  (open ? `<path d="M${x - 3.6} ${y}l2.6 3L${x + 3.8} ${y - 3}" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>` : "");
const words = (x: number, y: number, [key, status]: Task) =>
  `<text x="${x}" y="${y + 22}" font-weight="600" text-anchor="middle">${key}</text><text x="${x}" y="${y + 37}" fill="${COLOUR[STATE[status]]}" text-anchor="middle">${status}</text>`;

const WIDE = 270;
const tall = (g: Gate) => (g.items.length > 3 ? 78 : 66);
const [ITEM, TASK, NEXT] = [86, 154, 238];

/** One gate, WIDE by tall(). */
function gate({ items, to, task, next }: Gate): string {
  const y = items.length > 3 ? 34 : 23;
  const gap = items.length > 2 ? 17 : 20;
  const open = items.every(([, s]) => s === "in");
  const end = to === "start" ? 126 : TASK - 9;
  const out = items.map(([name, s], i) => {
    const at = y + (i - (items.length - 1) / 2) * gap;
    return line(`M${ITEM + 6} ${at}C112 ${at} 104 ${y} ${end} ${y}`, s) + dot(ITEM, at, s) + `<text x="75" y="${at + 4.5}" text-anchor="end">${name}</text>`;
  });
  if (next) {
    const s = stands(task[1]);
    out.push(line(`M${TASK + 9} ${y}H217`, s), arrow(222, y, s === "in"), dot(NEXT + 3, y, stands(next[1])), words(NEXT, y, next));
  }
  out.push(to === "start" ? arrow(132, y, open) + dot(TASK, y, stands(task[1])) : ring(TASK, y, open), words(TASK, y, task));
  return out.join("");
}

const card = (left: number, top: number, width: number, height: number) =>
  `<rect x="${left}" y="${top}" width="${width}" height="${height}" rx="8" fill="#fff" stroke="#8a93a3" stroke-width="1.2"/>`;
const column = (left: number, top: number, width: number, height: number) =>
  `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="#eceef2"/><rect x="${left}" y="${top}" width="${width}" height="30" fill="#1f6b5c"/>` +
  `<text x="${left + width / 2}" y="${top + 21}" fill="#fff" font-weight="700" text-anchor="middle">Your tasks</text>`;

export const COLUMN = WIDE + 16;
/** A lane beside the others: each gate level with its step, whose box starts at `top(step)`. */
export const beside = (gates: Gate[], left: number, height: number, top: (step: number) => number) =>
  [
    column(left, 0, COLUMN, height),
    ...gates.map((g) => {
      const y = top(g.step) - 7;
      return `${card(left + 8, y, WIDE, tall(g))}<text x="${left + 15}" y="${y + tall(g) - 7}" font-weight="700" font-size="12" fill="#5e6673">${g.step}</text><g transform="translate(${left + 8} ${y})" font-size="12.5">${gate(g)}</g>`;
    }),
  ].join("\n  ");

/** Under the lanes, for a phone: larger, because the whole picture gets smaller there. */
export function below(gates: Gate[], top: number, width: number): { svg: string; height: number } {
  const SCALE = 1.6;
  const cards: string[] = [];
  let y = top + 40;
  for (const g of gates) {
    const height = 28 + tall(g) * SCALE;
    cards.push(`${card(10, y, width - 20, height)}<text x="22" y="${y + 24}" font-weight="700" font-size="19" fill="#5e6673">After step ${g.step}</text><g transform="translate(${(width - WIDE * SCALE) / 2} ${y + 28}) scale(${SCALE})" font-size="12.5">${gate(g)}</g>`);
    y += height + 10;
  }
  return { svg: [column(0, top, width, y - top), ...cards].join("\n  "), height: y - top };
}

/** The column in words, for screen readers. */
export const tasksSaid = (gates: Gate[]) =>
  gates
    .map((g) => `After step ${g.step}: ${g.items.map(([n, s]) => `${n} ${SAID[s]}`).join(", ")}; ${[g.task, ...(g.next ? [g.next] : [])].map(([k, s]) => `${k} ${s}`).join(", ")}`)
    .join(". ");
