import type { JSX } from "@solidjs/web";
import { createSignal, For, Match, onSettled, Switch } from "solid-js";
import { AGENT_TOC, AgentDocs } from "./AgentDocs";
import "./site.css";

/**
 * The public pages (overview, docs, about, support, privacy), part of the app
 * so the same nav shows signed in or out. Replaces the separate Astro site.
 */
export type SitePage = "overview" | "docs" | "about" | "support" | "privacy";

export const SITE_NAV: { page: SitePage; label: string }[] = [
  { page: "docs", label: "Docs" },
  { page: "about", label: "About" },
  { page: "support", label: "Support" },
];

export function SitePages(props: { page: SitePage; go: (p: SitePage) => void; signedIn?: boolean }) {
  return (
    <article class={{ site: true, withtoc: props.page === "docs" }}>
      <Switch>
        <Match when={props.page === "overview"}>
          <Overview go={props.go} />
        </Match>
        <Match when={props.page === "docs"}>
          <Docs />
        </Match>
        <Match when={props.page === "about"}>
          <About />
        </Match>
        <Match when={props.page === "support"}>
          <Support go={props.go} />
        </Match>
        <Match when={props.page === "privacy"}>
          <Privacy />
        </Match>
      </Switch>
      <footer class="sitefoot">
        <For each={[...SITE_NAV, { page: "privacy" as const, label: "Privacy" }]}>
          {(n) => (
            <button class="link" onClick={() => props.go(n.page)}>
              {n.label}
            </button>
          )}
        </For>
      </footer>
    </article>
  );
}

/** The same three projects before and after Pivot: what the landing page is about. */
const MODES = [
  { folder: "synth-test-2", mode: "Experiment", tone: "try", name: "Granular synth", now: "Two prototypes in. Pick one by Friday or let it go." },
  { folder: "new-idea-FINAL", mode: "Late-night idea", tone: "nap", name: "Podcast for cats", now: "Abandoned: no cat finished an episode." },
  { folder: "client-app", mode: "Actual deadline", tone: "due", name: "Booking site", now: "Due Thursday. One step needs you, on the Mac." },
];

function Overview(props: { go: (p: SitePage) => void }) {
  return (
    <>
      <p class="overline">For one person and their AI agents</p>
      <h1>Not every project is serious. Know which ones are.</h1>
      <p class="lede">
        You have an experiment, a late-night idea that went nowhere and something due on Thursday. In a list of agent
        sessions they all look the same.
      </p>
      <div class="modes">
        <div class="mixed" aria-label="Without Pivot">
          <For each={[MODES[1], MODES[2], MODES[0]]}>{(m) => <code>{m.folder}</code>}</For>
        </div>
        <ul aria-label="With Pivot">
          <For each={MODES}>
            {(m) => (
              <li class={`mode-${m.tone}`}>
                <span class="modetag">{m.mode}</span>
                <b>{m.name}</b>
                <span>{m.now}</span>
              </li>
            )}
          </For>
        </ul>
      </div>
      <section class="workstyle">
        <h2>Tell Pivot how you work. Your agents read it.</h2>
        <blockquote>Small PRs. One question at a time. Ask before touching CI. No calls before ten.</blockquote>
        <p>Write it once in Settings. Every agent gets it when it checks in, whichever project it's on.</p>
      </section>
      <div class="row">
        <button onClick={() => props.go("docs")}>Read the docs</button>
        <button class="ghost" onClick={() => props.go("about")}>
          Why it exists
        </button>
      </div>
    </>
  );
}

interface ShotProps {
  /** File stem in public/docs; scripts/doc-shots.mjs makes the -light and -dark versions. */
  name: string;
  title: string;
  text: string;
  /** Pixel size of the image, so the page doesn't jump as it loads. */
  size: [number, number];
}

/** The screens that matter, in the order you meet them. The same tour is docs/guide.md. */
const TOUR: ShotProps[] = [
  { name: "home", size: [2880, 1800], title: "Home", text: "Projects gone quiet, today's plan with what carried over (↻2 is two days), and the steps waiting on you, grouped by where they happen." },
  { name: "tasks", size: [2880, 1800], title: "A project's tasks", text: "Grouped by track. Each row shows where a step needs you, Done-when evidence, milestone, Today star, priority and status. Drag to reorder or change track." },
  { name: "board", size: [2880, 1800], title: "The board", text: "The same tasks by status, here with one lane per track. Later and dropped tasks are only in the task list." },
  { name: "task", size: [2880, 1800], title: "A task", text: "Status and place at the top, then Done-when checks with their evidence, links, and the agent's work log." },
  { name: "evidence", size: [1240, 478], title: "Closing without evidence", text: "Pivot asks first. Add the evidence, close anyway, or stop asking for this project." },
  { name: "project", size: [2880, 1800], title: "The Project tab", text: "The brief and rules every agent session reads first, then milestones, places, artifacts, sessions, and the buttons to shelve, merge or delete." },
  { name: "stage", size: [1240, 874], title: "Changing stage", text: "Pausing asks for a wake date or a condition; abandoning asks why. That note is what makes a project revivable." },
  { name: "shelf", size: [2352, 624], title: "The Shelf", text: "Paused, abandoned and retired projects, each with its note and one button to bring it back." },
  { name: "command", size: [1240, 418], title: "Find or run", text: "⌘K (Ctrl K) finds tasks and projects and runs any action." },
];

function Shot(props: ShotProps) {
  const src = (scheme: "light" | "dark") => `/docs/${props.name}-${scheme}.webp`;
  return (
    <figure class="shot">
      <picture>
        <source srcset={src("dark")} media="(prefers-color-scheme: dark)" />
        <img src={src("light")} alt={`${props.title}. ${props.text}`} width={props.size[0] / 2} height={props.size[1] / 2} loading="lazy" />
      </picture>
      <figcaption>
        <b>{props.title}.</b> {props.text}
      </figcaption>
    </figure>
  );
}

const TOC: [string, string][] = [
  ["d-tour", "Tour"],
  ["d-model", "The model"],
  ["d-stages", "Stages"],
  ["d-tasks", "Tasks"],
  ["d-you", "How you work"],
  ...AGENT_TOC,
  ["d-keys", "Keyboard"],
  ["d-import", "Import from Jira"],
];

/** Left panel of section links; the one being read is marked as the page scrolls. */
function Toc() {
  const [active, setActive] = createSignal(TOC[0][0]);
  let nav!: HTMLElement;
  /** A section just clicked stays marked while its heading shows: the last ones can't scroll to the top. */
  let clicked: string | null = null;
  const track = () => {
    // The pane that scrolls: the app's main area, or the window when signed out.
    const pane = nav.closest(".sitewrap") ?? document.scrollingElement!;
    const box = pane === document.scrollingElement ? { top: 0, height: window.innerHeight } : pane.getBoundingClientRect();
    const y = (id: string) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) - box.top;
    if (clicked && y(clicked) >= -4 && y(clicked) < box.height) return setActive(clicked);
    clicked = null;
    // Reading line near the top, sliding to the bottom over the last screenful so the final sections get their turn.
    const left = pane.scrollHeight - pane.scrollTop - box.height;
    const line = Math.max(100, box.height - left);
    setActive(TOC.filter(([id]) => y(id) <= line).at(-1)?.[0] ?? TOC[0][0]);
  };
  onSettled(() => {
    // Scroll events don't bubble; capturing on window hears either pane.
    window.addEventListener("scroll", track, { capture: true, passive: true });
    window.addEventListener("resize", track);
    track();
    return () => {
      window.removeEventListener("scroll", track, { capture: true });
      window.removeEventListener("resize", track);
    };
  });
  return (
    <nav class="toc" aria-label="On this page" ref={nav}>
      <For each={TOC}>
        {([id, label]) => (
          <a href={`#${id}`} aria-current={active() === id ? "location" : undefined} onClick={() => setActive((clicked = id))}>
            {label}
          </a>
        )}
      </For>
    </nav>
  );
}

function Docs() {
  const url = typeof location === "undefined" ? "https://<your-pivot>/mcp" : `${location.origin}/mcp`;
  return (
    <div class="docs">
      <Toc />
      <div class="docsbody">
      <p class="overline">Docs</p>
      <h1>Using Pivot</h1>
      <h2 id="d-tour">Tour</h2>
      <For each={TOUR}>{(s) => <Shot {...s} />}</For>

      <h2 id="d-model">The model</h2>
      <ul>
        <li>
          <b>Project</b>: one thing you are making. It has a brief (what and why), rules (standing instructions for
          agents), an idle window, places and artifacts. Its two-letter badge and colour are yours to pick in the
          project's <i>Project</i> tab.
        </li>
        <li>
          <b>Track</b>: an optional line of attack inside a project, such as “Windows build” or “Docs”. Tracks can be
          done, dropped or superseded.
        </li>
        <li>
          <b>Task</b> or <b>Bug</b>: the work itself, with Done-when checks, a work log and links.
        </li>
        <li>
          <b>Milestone</b>: a dated target, such as 1.4.0.
        </li>
        <li>
          <b>Place</b>: where the work lives (a local folder per device, a git remote, a synced folder, a live site).
          Agents check in by git remote, then by path.
        </li>
        <li>
          <b>Artifact</b>: an output worth finding again (a build, doc, video or site), usable as Done-when evidence.
        </li>
      </ul>

      <h2 id="d-stages">Stages</h2>
      <table>
        <tbody>
          <For
            each={[
              ["Spark", "An idea. Lives on the Ideas page until it won't leave you alone."],
              ["Exploring", "Spikes and prototypes."],
              ["Building", "Real work: tracks, milestones, Today."],
              ["Shipped", "Out in the world and iterating."],
              ["Paused", "Off the list until a wake date or condition."],
              ["Abandoned", "Let go, with a reason, so future you can revive it."],
              ["Retired", "Finished on purpose. Archived."],
            ]}
          >
            {([s, d]) => (
              <tr>
                <td>
                  <b>{s}</b>
                </td>
                <td>{d}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <p>
        Paused, abandoned and retired projects live on the <i>Shelf</i>. To archive or abandon a project, use the
        buttons at the bottom of its <i>Project</i> tab, or click its stage. Delete is for mistakes: it can't be undone.
      </p>

      <h2 id="d-tasks">Tasks</h2>
      <p>
        A task moves Later → Ready → Doing → Needs you or Verify → Done. Dropped needs a reason or the task that
        supersedes it. Press <kbd>t</kbd> to put a task on Today.
      </p>

      <h2 id="d-you">How you work</h2>
      <p>
        <i>Settings → How you work</i> holds your priorities, your work style (“small PRs, ask before touching CI”) and
        an optional persona. Agents get all three from <code>checkin</code> and <code>standup</code>, on every project.
        Use a project's rules for anything that applies to that project only.
      </p>

      <AgentDocs url={url} />

      <h2 id="d-keys">Keyboard</h2>
      <p>
        <kbd>⌘K</kbd> (<kbd>Ctrl K</kbd>) finds and runs anything. <kbd>c</kbd> new task, <kbd>⇧P</kbd> new project,{" "}
        <kbd>j</kbd>/<kbd>k</kbd> move, <kbd>⏎</kbd> open, <kbd>s</kbd> status, <kbd>p</kbd> priority, <kbd>t</kbd>{" "}
        Today, <kbd>g h</kbd> home, <kbd>[</kbd> open or close the sidebar, <kbd>?</kbd> every shortcut.
      </p>

      <h2 id="d-import">Import from Jira</h2>
      <p>
        Pivot only reads from Jira. Connect with a site, email and API token, choose projects, run the preview (it
        writes nothing), then import. Epics become projects; stories with children become tracks. Importing again
        updates what earlier imports brought in, or starts fresh if you ask. Tasks keep their Jira keys unless you tick{" "}
        <i>Give tasks their project's key</i>; the old key still finds the task.
      </p>
      </div>
    </div>
  );
}

function About() {
  return (
    <>
      <p class="overline">About</p>
      <h1>A tracker for the way one person works with agents</h1>
      <p class="lede">
        Team trackers assume people hand work to people. Working with AI agents is different: you run many small
        projects at once, agents do the typing, and the scarce thing is your attention.
      </p>
      <h2>What it optimises for</h2>
      <ul>
        <li>
          <b>Your attention.</b> Home leads with what needs you and where, then today's plan.
        </li>
        <li>
          <b>Honest project lives.</b> Projects pause, get abandoned with a reason, or retire. Nothing rots silently on a
          board.
        </li>
        <li>
          <b>Agents as first-class users.</b> Everything you can do here, an agent can do over MCP, with its own token.
        </li>
        <li>
          <b>Speed.</b> Keyboard first. Edits apply instantly and save in the background.
        </li>
      </ul>
      <p>Pivot does no AI itself. It's an organiser; your agents bring the intelligence.</p>
    </>
  );
}

function Support(props: { go: (p: SitePage) => void }) {
  const qa: [string, JSX.Element][] = [
    ["Does the Jira import change anything in Jira?", "No. It only reads, and never creates, edits or deletes anything in your Jira site."],
    ["How do I archive a project?", "Open the project, then its Project tab, and choose Archive (retire) or Abandon at the bottom. Both keep everything and can be undone."],
    ["Where are the keyboard shortcuts?", <>Press <kbd>?</kbd> anywhere in the app.</>],
    ["My agent can't find the project.", "Add the repo's git remote or local path as a place on the project, or pass the project key to checkin."],
  ];
  return (
    <>
      <p class="overline">Support</p>
      <h1>Support</h1>
      <For each={qa}>
        {([q, a]) => (
          <details>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        )}
      </For>
      <p>
        Still stuck? See the{" "}
        <button class="link" onClick={() => props.go("docs")}>
          docs
        </button>
        .
      </p>
    </>
  );
}

function Privacy() {
  return (
    <>
      <p class="overline">Privacy</p>
      <h1>Privacy</h1>
      <p class="lede">Placeholder, not legal text.</p>
      <ul>
        <li>Your projects, tasks and agent sessions are stored in your own AWS account's database.</li>
        <li>A Jira API token is encrypted (AES-256-GCM) before it is stored, and only used to read.</li>
        <li>Pivot runs no AI and sends your content to no model provider. Your agents do what you tell them.</li>
        <li>Signing in sets the cookies and local storage it needs; nothing tracks you.</li>
      </ul>
    </>
  );
}
