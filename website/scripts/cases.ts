// Draws the use cases in docs/github-cases.md: a lane for each of You, Agent,
// GitHub and Stephen, and a box for each step, in the lane of whoever acts.
// Where tasks wait for each other, case-tasks.ts adds a column that shows it.
// Shapes and colours follow docs/design/app.md. Run `bun scripts/cases.ts`
// after a change here. A test fails when a picture in docs/images is older.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { below, beside, COLUMN, TASKS, tasksSaid, type Gate } from "./case-tasks";

type Who = "you" | "agent" | "github" | "stephen";
/** What a step leaves behind, drawn beside its words. */
type Mark = "not" | "now" | "wait" | "you" | "in" | "failed";
interface Step {
  who: Who;
  /** One or two lines of about 13 characters. */
  text: string[];
  mark?: Mark;
  /** Stephen waits from here until this step (counted from 1), for you or for GitHub. */
  until?: number;
}

export const CASES: Record<string, Step[]> = {
  merge: [
    { who: "agent", text: ["Opens a PR", "for TIDE-12"] },
    { who: "stephen", text: ["Links it to", "the task"], mark: "now" },
    { who: "github", text: ["Runs the", "checks"], mark: "in" },
    { who: "you", text: ["Merge it"] },
    { who: "stephen", text: ["Moves task", "to Verify"], mark: "now" },
    { who: "agent", text: ["Gives the", "evidence"] },
    { who: "you", text: ["Read it,", "press Done"] },
    { who: "stephen", text: ["Task is", "Done"], mark: "in" },
  ],
  review: [
    { who: "agent", text: ["Opens a PR", "in your name"] },
    { who: "stephen", text: ["Lists it in", "Needs you"], mark: "you", until: 5 },
    { who: "github", text: ["Runs the", "checks"], mark: "in" },
    { who: "you", text: ["Review it", "and merge"] },
    { who: "stephen", text: ["Takes it off", "your list"], mark: "in" },
  ],
  comments: [
    { who: "github", text: ["Sam leaves", "2 comments"] },
    { who: "stephen", text: ["Needs you:", "2 unresolved"], mark: "you", until: 6 },
    { who: "you", text: ["Ask an agent", "to fix them"] },
    { who: "agent", text: ["Pushes", "the fixes"] },
    { who: "you", text: ["Resolve, then", "ask Sam again"] },
    { who: "stephen", text: ["Takes it off", "your list"], mark: "in" },
  ],
  build: [
    { who: "agent", text: ["Says TIDE-12", "needs a build"] },
    { who: "stephen", text: ["Holds the", "task back"], mark: "wait", until: 5 },
    { who: "you", text: ["Push the", "tag v1.4.0"] },
    { who: "github", text: ["The build", "passes"], mark: "in" },
    { who: "stephen", text: ["Frees it and", "links files"], mark: "in" },
    { who: "agent", text: ["Starts the", "task"], mark: "now" },
  ],
  "build-fails": [
    { who: "github", text: ["The build", "fails"], mark: "failed" },
    { who: "stephen", text: ["Task goes to", "Needs you"], mark: "you", until: 5 },
    { who: "you", text: ["Fix it, run it", "again"] },
    { who: "github", text: ["A new run", "starts"], mark: "now" },
    { who: "stephen", text: ["Task waits", "again"], mark: "wait", until: 7 },
    { who: "github", text: ["This time it", "passes"], mark: "in" },
    { who: "stephen", text: ["Task can", "start"], mark: "in" },
  ],
  release: [
    { who: "agent", text: ["Finishes the", "last 1.4 task"] },
    { who: "you", text: ["Publish", "v1.4.0"] },
    { who: "github", text: ["The release", "is out"], mark: "in" },
    { who: "stephen", text: ["Closes the", "milestone 1.4"], mark: "in" },
  ],
  alert: [
    { who: "github", text: ["Finds a weak", "package"], mark: "failed" },
    { who: "stephen", text: ["Makes a task", "in Ready"], mark: "not" },
    { who: "agent", text: ["Updates it,", "opens a PR"] },
    { who: "you", text: ["Merge it"] },
    { who: "github", text: ["Says it's", "fixed"], mark: "in" },
    { who: "stephen", text: ["Moves task", "to Done"], mark: "in" },
  ],
};

const LANES: { who: Who; name: string; head: string; band: string }[] = [
  { who: "you", name: "You", head: "#1b1d21", band: "#ffffff" },
  { who: "agent", name: "Agent", head: "#5e6673", band: "#f4f5f7" },
  { who: "github", name: "GitHub", head: "#3a4150", band: "#e3e7ee" },
  { who: "stephen", name: "Stephen", head: "#3b5bdb", band: "#dfe5fb" },
];
const COLOUR: Record<Mark, string> = { not: "#6b7585", now: "#2f6feb", wait: "#5e6673", you: "#b34700", in: "#2b8a3e", failed: "#c92a2a" };
const MEANS: Record<Mark, string> = { not: "not started", now: "under way", wait: "waits for GitHub", you: "waits for you", in: "done", failed: "failed" };

const LANE = 130, TOP = 40, ROW = 74, BOX = 116, TALL = 52;
const x = (who: Who) => LANES.findIndex((l) => l.who === who) * LANE + LANE / 2;
const y = (i: number) => TOP + 14 + i * ROW + TALL / 2;
/** The dashed line runs beside the middle, where the arrows leave. */
const ASIDE = 34;

function mark(m: Mark, cx: number, cy: number): string {
  const c = COLOUR[m];
  if (m === "failed") return `<path d="M${cx - 5} ${cy - 5}l10 10m0-10l-10 10" stroke="${c}" stroke-width="3" stroke-linecap="round"/>`;
  if (m === "not") return `<circle cx="${cx}" cy="${cy}" r="5" fill="#fff" stroke="${c}" stroke-width="2"/>`;
  if (m === "now") return `<circle cx="${cx}" cy="${cy}" r="3.5" fill="${c}"/><circle cx="${cx}" cy="${cy}" r="7" fill="none" stroke="${c}" stroke-width="1.5"/>`;
  if (m === "wait") return `<path d="M${cx - 8} ${cy}h16" stroke="${c}" stroke-width="3" stroke-dasharray="4 2"/>`;
  return `<circle cx="${cx}" cy="${cy}" r="6" fill="${c}"/>`;
}

/** `gates` go beside the lanes, or under them for a phone. */
export function draw(steps: Step[], gates?: Gate[], phone = false): string {
  const lanes = LANE * LANES.length;
  const width = gates && !phone ? lanes + COLUMN : lanes;
  const end = y(steps.length - 1) + TALL / 2 + 14;
  let height = end + 34;
  const out: string[] = [];
  for (const [i, l] of LANES.entries()) {
    out.push(`<rect x="${i * LANE}" width="${LANE}" height="${end}" fill="${l.band}"/>`);
    out.push(`<rect x="${i * LANE}" width="${LANE}" height="30" fill="${l.head}"/>`);
    out.push(`<text x="${i * LANE + LANE / 2}" y="21" fill="#fff" font-weight="700" text-anchor="middle">${l.name}</text>`);
  }
  steps.forEach((s, i) => {
    if (s.until) out.push(`<path d="M${x(s.who) + ASIDE} ${y(i) + TALL / 2}V${y(s.until - 1) - TALL / 2}" stroke="${COLOUR[s.mark!]}" stroke-width="3" stroke-dasharray="7 5"/>`);
    const next = steps[i + 1];
    if (!next) return;
    const [x1, y1, x2, y2] = [x(s.who), y(i) + TALL / 2, x(next.who), y(i + 1)];
    out.push(`<path d="M${x1} ${y1}V${y2 - 10}q0 10 ${x2 > x1 ? 10 : -10} 10H${x2 + (x2 > x1 ? -1 : 1) * (BOX / 2 + 3)}" fill="none" stroke="#1b1d21" stroke-width="2" marker-end="url(#to)"/>`);
  });
  steps.forEach((s, i) => {
    const [left, top] = [x(s.who) - BOX / 2, y(i) - TALL / 2];
    out.push(`<rect x="${left}" y="${top}" width="${BOX}" height="${TALL}" rx="8" fill="#fff" stroke="${s.mark === "you" || s.mark === "failed" ? COLOUR[s.mark] : "#8a93a3"}" stroke-width="${s.mark === "you" || s.mark === "failed" ? 2 : 1.2}"/>`);
    out.push(`<text x="${left + 8}" y="${top + 18}" font-weight="700" font-size="12" fill="#5e6673">${i + 1}</text>`);
    if (s.mark) out.push(mark(s.mark, left + 12, top + 36));
    s.text.forEach((line, n) => out.push(`<text x="${left + 24}" y="${y(i) + 5 + (n - (s.text.length - 1) / 2) * 17}" font-size="13.5">${line}</text>`));
  });
  let at = 12;
  for (const m of [...new Set(steps.flatMap((s) => s.mark ?? []))]) {
    out.push(mark(m, at + 4, end + 19), `<text x="${at + 18}" y="${end + 24}" font-size="13" fill="#5e6673">${MEANS[m]}</text>`);
    at += 40 + MEANS[m].length * 6.6;
  }
  if (gates && phone) {
    const { svg, height: more } = below(gates, height, lanes);
    out.push(svg);
    height += more;
  } else if (gates) out.push(beside(gates, lanes, height, (step) => y(step - 1) - TALL / 2));
  const label = steps.map((s, i) => `${i + 1}. ${LANES.find((l) => l.who === s.who)!.name}: ${s.text.join(" ")}`).join(". ") + (gates ? `. Your tasks. ${tasksSaid(gates)}` : "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="15" fill="#1b1d21">
  <defs><marker id="to" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 10 5 0 10z" fill="#1b1d21"/></marker></defs>
  <rect width="${width}" height="${height}" fill="#fff"/>
  ${out.join("\n  ")}
</svg>
`;
}

export const file = (name: string) => join(import.meta.dir, "../../docs/images", `case-${name}.svg`);

/** Every picture: file name without `case-`, and what is in it. */
export const pictures = (): [name: string, svg: string][] =>
  Object.entries(CASES).flatMap(([name, steps]): [string, string][] => {
    const gates = TASKS[name];
    return gates ? [[name, draw(steps, gates)], [`${name}-phone`, draw(steps, gates, true)]] : [[name, draw(steps)]];
  });

if (import.meta.main) for (const [name, svg] of pictures()) writeFileSync(file(name), svg);
