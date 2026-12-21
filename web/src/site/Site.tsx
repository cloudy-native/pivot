import type { JSX } from "@solidjs/web";
import { For, Match, Switch } from "solid-js";
import { CopyBlock } from "../app/bits";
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
    <article class="site">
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

function Overview(props: { go: (p: SitePage) => void }) {
  return (
    <>
      <p class="overline">For one person and their AI agents</p>
      <h1>Keep every project you and your agents run in one place.</h1>
      <p class="lede">
        Pivot is a tracker for people who build with AI coding agents. Projects move through a life (idea, exploring,
        building, shipped, paused), agents check in over MCP, log what they did and hand you the steps only you can do.
        You see what needs you, what to do today, and which projects have gone quiet.
      </p>
      <div class="row">
        <button onClick={() => props.go("docs")}>Read the docs</button>
        <button class="ghost" onClick={() => props.go("about")}>
          Why it exists
        </button>
      </div>
      <h2>What you get</h2>
      <ul class="cards">
        <li>
          <b>Needs you, by place</b>
          <span>Agents mark steps that need a human and say where: “on the Windows laptop”, “in the App Store console”.</span>
        </li>
        <li>
          <b>Today, with carry-over</b>
          <span>A short must and stretch list. Unfinished items carry over and show how many days they slipped.</span>
        </li>
        <li>
          <b>Standup</b>
          <span>Each project has an idle window. Past it, the standup asks: revive, pause, abandon or retire?</span>
        </li>
        <li>
          <b>Done-when, with evidence</b>
          <span>Tasks list what “done” means. Agents attach evidence; closing without it asks first.</span>
        </li>
      </ul>
    </>
  );
}

const SKILLS_URL = "https://github.com/cloudy-native/relay-the-work-organizer/tree/main/skills";

const AGENT_SKILLS: [string, string][] = [
  ["pivot-standup", "The daily standup. Asks about blockers, stalled tasks, carried items and idle projects before it changes anything."],
  ["pivot-checkin", "Start of a coding session: check in, follow the project's rules, pick a task with you."],
  ["pivot-wrap-up", "End of a session: log, link, record artifacts and needs-you steps, propose tomorrow."],
  ["pivot-capture", "A sentence becomes a task, bug or idea in the right project, with Done-when checks."],
  ["pivot-triage-ideas", "Go through the ideas inbox: explore, fold into a project, keep or let go."],
  ["pivot-plan-day", "Propose today's Must and Stretch, then save what you agree to."],
  ["pivot-weekly-review", "Every project once a week: what shipped, what stalled, milestones, next week's focus."],
  ["pivot-needs-you", "Clear the steps waiting on you, one place at a time."],
  ["pivot-verify-task", "Close a task against its Done-when checks with evidence the agent actually saw."],
  ["pivot-shelve-project", "Pause, abandon, retire or ship a project with a reason and a trail for later."],
  ["pivot-revive-project", "Catch up on a shelved project and bring it back."],
  ["pivot-new-project", "Interview you for a brief, rules, places, tracks and first tasks."],
];

const MCP_TOOLS: [string, string][] = [
  ["checkin", "Start of every session: finds the project for this repo and returns its brief, rules, places, what needs you and what's ready."],
  ["whats_next", "Ready tasks, ranked: today's plan first, then priority and your order. New tasks start at the top."],
  ["capture", "A task or bug from one sentence, or a new idea (Spark)."],
  ["start / log / link", "Take a task, write to its work log, attach PRs, commits and docs."],
  ["needs_you", "Hand a step to you, and say where it has to happen."],
  ["verify / done / drop", "Close work against its Done-when checks, or let it go with a reason."],
  ["plan_day / standup", "Today's plan, and the daily look across projects."],
  ["project_stage / project_update", "Move a project through its life; edit its brief, rules and idle window."],
  ["place_add / where / artifact", "Where the work lives on each device; outputs worth finding again."],
  ["wrap_up", "End a session with a summary."],
  ["delete_task / delete_project", "Remove mistakes and test items for good. The key must be typed back, and only a spark, abandoned or retired project can go."],
  ["unlink / place_remove / artifact_remove", "Take back a link, a place (or one device's path) or an artifact."],
];

function Docs() {
  const url = typeof location === "undefined" ? "https://<your-pivot>/mcp" : `${location.origin}/mcp`;
  return (
    <>
      <p class="overline">Docs</p>
      <h1>Using Pivot</h1>
      <nav class="toc" aria-label="On this page">
        <a href="#d-model">The model</a>
        <a href="#d-stages">Stages</a>
        <a href="#d-tasks">Tasks</a>
        <a href="#d-agents">Connect an agent</a>
        <a href="#d-tools">MCP tools</a>
        <a href="#d-skills">Agent skills</a>
        <a href="#d-keys">Keyboard</a>
        <a href="#d-import">Import from Jira</a>
      </nav>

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

      <h2 id="d-agents">Connect an agent</h2>
      <ol>
        <li>
          Open <i>Settings</i>, then <i>Connect an agent (MCP)</i>. Create a token for each agent; read-only tokens can
          look but not change anything.
        </li>
        <li>
          Add the server to your agent. For Claude Code:
          <CopyBlock text={`claude mcp add --transport http pivot ${url} --header "Authorization: Bearer <token>"`} label="Copy command" />
        </li>
        <li>
          Register the repo as a place on the project (or let the agent's first <code>checkin</code> do it), so
          sessions find the right project.
        </li>
      </ol>

      <h2 id="d-tools">MCP tools</h2>
      <table>
        <tbody>
          <For each={MCP_TOOLS}>
            {([t, d]) => (
              <tr>
                <td>
                  <code>{t}</code>
                </td>
                <td>{d}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>

      <h2 id="d-skills">Agent skills</h2>
      <p>
        Skills teach an agent Pivot's routines, such as a standup that asks you before it changes anything. They live
        in the repo's <a href={SKILLS_URL}>skills folder</a>. For Claude Code, copy them into{" "}
        <code>~/.claude/skills</code>, start a new session, and say “run my standup” or type{" "}
        <code>/pivot-standup</code>.
      </p>
      <CopyBlock text="cp -R skills/pivot-* ~/.claude/skills/" label="Copy command" />
      <table>
        <tbody>
          <For each={AGENT_SKILLS}>
            {([t, d]) => (
              <tr>
                <td>
                  <code>{t}</code>
                </td>
                <td>{d}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>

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
        updates what earlier imports brought in, or starts fresh if you ask.
      </p>
    </>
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
