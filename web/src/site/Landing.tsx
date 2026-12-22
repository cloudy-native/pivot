import { createSignal, For, Show } from "solid-js";
import { CopyBlock } from "../app/bits";
import type { SitePage } from "./Site";
import "./landing.css";

/**
 * The home page. The one page that gets to be loud: the app and the other
 * pages stay plain, so all of its styles live in landing.css under .landing.
 */

const REPO_URL = "https://github.com/cloudy-native/relay-the-work-organizer";

const MODES = [
  { tone: "try", folder: "synth-test-2", big: "Maybe", mode: "Experiment", name: "Granular synth", now: "Two prototypes in. Pick one or let it go." },
  { tone: "night", folder: "new-idea-FINAL", big: "3:12 am", mode: "Late-night idea", name: "Podcast for cats", now: "Abandoned. No cat finished an episode." },
  { tone: "due", folder: "client-app", big: "Thursday", mode: "Actual deadline", name: "Booking site", now: "One step needs you, on the Mac." },
];

export function Landing(props: { go: (p: SitePage) => void }) {
  return (
    <>
      <header class="hero">
        <h1>Not every project is serious. Know which ones are.</h1>
        <div>
          <p>
            An experiment, a late-night idea that went nowhere and something due on Thursday. In a list of agent sessions
            they all look the same. Pivot keeps them apart.
          </p>
        </div>
      </header>

      <div class="free">
        <p>
          <b>Free, and completely open source.</b> I built Pivot for myself and I'm giving it away. There's nothing to buy
          and nobody to pay but AWS: it runs in your own account, for pennies a day.
        </p>
        <div class="row">
          <a class="btn" href={REPO_URL}>
            Get the code
          </a>
          <button class="ghost" onClick={() => props.go("docs")}>
            Read the docs
          </button>
        </div>
      </div>

      <ul class="modes">
        <For each={MODES}>
          {(m) => (
            <li>
              <code>{m.folder}</code>
              <div class={`poster ${m.tone}`}>
                <span class="mode">{m.mode}</span>
                <span class="big">{m.big}</span>
                <b>{m.name}</b>
                <span>{m.now}</span>
              </div>
            </li>
          )}
        </For>
      </ul>

      <section class="fast">
        <div>
          <h2>Insanely fast.</h2>
          <p>It feels like a desktop app that happens to run in a browser. Built with Solid, so a change redraws only what changed.</p>
        </div>
        <SpeedGrid />
      </section>

      <section class="tech">
        <div class="sleep">
          <h2>The database sleeps when you do.</h2>
          <p>Pivot is 100% serverless. Stop working and the database switches itself off. It takes about 15 seconds to wake.</p>
          <SleepChart />
        </div>
        <div class="rust">
          <h2>Rust at the back.</h2>
          <p>Every request is answered by a small Rust program that starts in milliseconds and stops when it's done.</p>
        </div>
      </section>

      <section class="drive">
        <div>
          <h2>MCP so your agent can drive.</h2>
          <ol>
            <li><code>checkin</code> reads the brief and your rules</li>
            <li><code>start</code> takes a task</li>
            <li><code>needs_you</code> hands you the step it can't do</li>
            <li><code>verify</code> closes it with evidence</li>
          </ol>
        </div>
        <div>
          <h2>Skills so you can.</h2>
          <p class="say">“Run my standup.”</p>
          <p class="say">“Pause the synth until March.”</p>
          <p class="say">“What do you need from me?”</p>
          <CopyBlock text={`npx skills add ${location.origin}`} label="Copy command" />
        </div>
      </section>

      <section class="style">
        <h2>Tell Pivot how you work. Your agents read it.</h2>
        <blockquote>Small PRs. One question at a time. Ask before touching CI. No calls before ten.</blockquote>
        <p>Write it once in Settings. Every agent gets it when it checks in, whichever project it's on.</p>
      </section>

      <section class="price">
        <h2>Less than a Starbucks a month.</h2>
        <p>
          Pivot only wakes when you look at your projects or an agent has something to tell it. The rest of the time it's
          asleep and out of your way.
        </p>
        <p>Industrial-strength, on your own AWS account. That's the whole bill for light use, and it goes to AWS.</p>
      </section>
    </>
  );
}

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

/** An example day: database capacity by half hour. Zero means paused. */
const DAY = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 5, 2, 1, 0, 0, 0, 0, 0, 0, 2, 3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 6, 3, 2, 1, 0, 0, 0];

function SleepChart() {
  return (
    <figure>
      <svg viewBox="0 0 480 84" role="img" aria-label="An example day: the database is off except for three short stretches of work">
        <For each={DAY}>{(v, i) => <rect x={i() * 10 + 1} y={v ? 78 - v * 12 : 76} width="8" height={v ? v * 12 + 2 : 2} rx="1" class={v ? "awake" : "asleep"} />}</For>
      </svg>
      <figcaption>
        <span>Midnight</span>
        <span>An example day. Flat means off.</span>
        <span>Midnight</span>
      </figcaption>
    </figure>
  );
}
