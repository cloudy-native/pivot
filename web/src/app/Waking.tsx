/**
 * Modal shown while Aurora resumes from auto-pause, which can happen on any
 * call (first load, or a save after a long idle), so the workspace mounts it
 * over whatever is on screen. Pure CSS/SVG animation; the
 * quote is picked from a bundled list by date (no network: the CSP allows
 * same-origin connects only, and a third-party call would slow the wait).
 */
import { holdFocus } from "./focus";
import "./waking.css";

const QUOTES: [string, string][] = [
  ["It always takes longer than you expect, even when you take into account Hofstadter's Law.", "Douglas Hofstadter"],
  ["Adopt the pace of nature: her secret is patience.", "Ralph Waldo Emerson"],
  ["Simplicity is prerequisite for reliability.", "Edsger W. Dijkstra"],
  ["Make it work, make it right, make it fast.", "Kent Beck"],
  ["Premature optimization is the root of all evil.", "Donald Knuth"],
  ["Plans are worthless, but planning is everything.", "Dwight D. Eisenhower"],
  ["Programs must be written for people to read, and only incidentally for machines to execute.", "Harold Abelson"],
  ["Adding manpower to a late software project makes it later.", "Fred Brooks"],
  ["Well begun is half done.", "Aristotle"],
  ["Perfection is achieved not when there is nothing more to add, but when there is nothing left to take away.", "Antoine de Saint-Exupéry"],
  ["Rest is not idleness.", "John Lubbock"],
  ["Festina lente. (Make haste slowly.)", "Augustus"],
  ["Walking on water and developing software from a specification are easy if both are frozen.", "Edward V. Berard"],
  ["The cheapest, fastest, and most reliable components are those that aren't there.", "Gordon Bell"],
  ["Any fool can write code that a computer can understand. Good programmers write code that humans can understand.", "Martin Fowler"],
  ["Weeks of coding can save you hours of planning.", "Unknown"],
];

/** Same quote all day, a new one tomorrow (local date). */
export function quoteOfTheDay(d = new Date()): [string, string] {
  const day = Math.floor((d.getTime() - d.getTimezoneOffset() * 60_000) / 86_400_000);
  return QUOTES[day % QUOTES.length];
}

export default function Waking() {
  const [text, by] = quoteOfTheDay();
  let el!: HTMLDivElement;
  holdFocus(() => el);
  return (
    <div class="backdrop wk-backdrop">
    <div ref={el} class="modal waking" tabindex="-1" role="alertdialog" aria-modal="true" aria-labelledby="wk-title" aria-describedby="wk-why" aria-live="polite">
      <svg class="wk-db" viewBox="0 0 64 72" width="72" height="81" aria-hidden="true">
        <g class="wk-zzz">
          <text x="44" y="14">z</text>
          <text x="50" y="8">z</text>
          <text x="56" y="2">z</text>
        </g>
        <path class="wk-body" d="M8 18v42c0 5 10.7 9 24 9s24-4 24-9V18" />
        <path class="wk-ring wk-r1" d="M8 32c0 5 10.7 9 24 9s24-4 24-9" />
        <path class="wk-ring wk-r2" d="M8 46c0 5 10.7 9 24 9s24-4 24-9" />
        <ellipse class="wk-top" cx="32" cy="18" rx="24" ry="9" />
        <circle class="wk-led wk-l1" cx="46" cy="37" r="2" />
        <circle class="wk-led wk-l2" cx="46" cy="51" r="2" />
        <circle class="wk-led wk-l3" cx="46" cy="64" r="2" />
      </svg>
      <h2 id="wk-title">Waking the database…</h2>
      <p class="muted" id="wk-why">
        After a long idle break the database pauses itself, so it costs nothing while nobody's using it. The first
        request back wakes it up, which takes about 15 seconds. Nothing you just did is lost: it saves as soon as
        the database is awake.
      </p>
      <div class="wk-bar" aria-hidden="true">
        <span />
      </div>
      <figure class="wk-quote">
        <figcaption class="muted small">Quote of the day</figcaption>
        <blockquote>“{text}”</blockquote>
        <cite class="muted small">— {by}</cite>
      </figure>
    </div>
    </div>
  );
}
