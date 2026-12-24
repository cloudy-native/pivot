# Using Pivot

A tour of the app through the moments you meet most. The screens show the demo workspace. To set Pivot up, see
[Install Pivot](install.md); to connect an agent, see [Connect your agents](agents.md).

## The model

- **Project**: one thing you are making. It has a brief (what and why), rules (standing instructions for agents), an idle
  window, places and artifacts. Its two-letter badge and colour are yours to pick in its **Project** tab.
- **Track**: an optional line of work inside a project, such as "Windows build" or "Docs". Tracks can be done, dropped or
  superseded.
- **Task** or **Bug**: the work itself, with Done-when checks, a work log and links. It moves *Later → Ready → Doing →
  Needs you* or *Verify → Done*. *Dropped* asks for a reason or the task that supersedes it.
- **Milestone**: an outcome a project is heading for, such as 1.4.0 or "Members can book". It has a sentence on what done
  looks like, and a date if there is a real one.
  Agents pick its tasks sooner once it is a week away.
- **Place**: where the work lives (a local folder per device, a git remote, a synced folder, a live site). Agents check in
  by git remote, then by path.
- **Artifact**: an output worth finding again (a build, doc, video or site), usable as Done-when evidence.

[The words Pivot uses](words.md) explains these and all the others, with pictures.

## Start on Home

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/home-dark.webp">
  <img src="images/home-light.webp" alt="Home with Standup, Today, Needs you and Projects">
</picture>

What your agents do shows up here, and everywhere else in the app, within a few seconds. No reload needed. If a task arrives or moves out of sight, the page scrolls to it, unless you're typing. After Pivot itself is updated, an open tab offers to reload.

To refresh by hand, choose **Refresh** in the menu under your name, or in the command bar (⌘K). If you opened Pivot from your
Home Screen, you can also pull down at the top of a page or an open task. Both load a new version of Pivot if there is one.

- **Standup** lists projects idle past their window (14 days unless you change it) and paused projects whose wake date has
  come, each with a suggested move. It also names milestones that need a decision: late, due within 7 days with open work, or
  with every task done but still open.
- **Today** holds a short *Must* and *Stretch* list. Unfinished items carry over: `↻2` means two days late. Press `t` on
  any task to add it.
- **Coming up** lists the milestone each active project is heading for, and any other due within a month, with how far each
  one is. Press one to see its tasks. A project's card shows its next milestone too.
- **Needs you** groups the steps only you can do by where they happen: a device, an account, or *Decide*. Click a
  choice or **Done my part**, or write a **Reply**. The task goes back to Ready and the next agent session sees your answer.
  Tasks waiting for you to check the evidence sit under **Verify**. Once every check has evidence, **Close** marks the
  task Done from there.
- **Pull requests to review or merge** shows up there too once [GitHub is connected](#connect-github).
- **Stuck in Doing** lists tasks nobody has touched for 3 days.
- **Since yesterday** lists each agent session since yesterday morning: its summary, how long it ran, the tasks it touched
  and what it cost, if the agent said. Press a task to open it. [History](#see-what-changed) goes further back.

**Needs you**, with a decision, a step on the Mac and one on the Windows laptop:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/needs-dark.webp">
  <img src="images/needs-light.webp" width="560" alt="Needs you: steps grouped under Decide, Mac and Windows laptop, then Verify and Stuck in Doing">
</picture>

Answering takes one click:

<a class="clip" href="images/clip-answer-light.mp4">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/clip-answer-dark.webp">
  <img src="images/clip-answer-light.webp" alt="Clip: a click on one of two choices, and the decision leaves Needs you">
</picture>
</a>

**Since yesterday**, with each session's tasks and cost:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/recent-dark.webp">
  <img src="images/recent-light.webp" alt="Since yesterday: five agent sessions, each with its summary, length, cost and tasks">
</picture>

## Get a notification when an agent needs you

In **Settings**, under **Notifications**, choose **Turn on here** on each computer or phone you use. You then hear about
each new step, with its text, even when Pivot is closed. Click it to open the task. On iPhone and iPad, add Pivot to your
Home Screen first. To mute a project, clear **Notify me when an agent needs me here** in its **Project** tab.

Pivot fits a phone screen: the task opens full screen, with its close button always in reach, so you can answer from there.

<p class="phones">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/phone-home-dark.webp">
  <img src="images/phone-home-light.webp" width="260" alt="Needs you on a phone">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/phone-task-dark.webp">
  <img src="images/phone-task-light.webp" width="260" alt="A decision on a phone, with a button for each choice">
</picture>
</p>

## Connect GitHub

In **Settings**, under **GitHub**, choose **Connect GitHub**. GitHub asks you twice: to create an app that only you can use,
and to choose the repositories it may read. If your repositories are in an organization, say so first. Then give each project
its repository, such as `github.com/me/app`, under **Places** in its **Project** tab. (Agents add it when they check in.)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/github-dark.webp">
  <img src="images/github-light.webp" width="560" alt="Settings: GitHub connected, with two repositories">
</picture>

- **A task's links** say whether each pull request is a draft, open, merged or closed, and whether its checks passed.
- **Put a task's key in the title or branch**, such as "Fix the import (TIDE-12)", and the pull request links itself. If you
  remove the link, it stays removed. Pull requests from forks don't link themselves.
- **When the last open one merges**, a task in Ready or Doing moves to Verify. You still check it and close it.
  Merges from before you connected GitHub count too, for a task in Doing.
- **Needs you** lists open pull requests that ask for your review, are assigned to you, or were opened in your name with
  nobody else asked.

A task's links, with one pull request merged and one still running its checks:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/prs-dark.webp">
  <img src="images/prs-light.webp" width="460" alt="Links of a task: a merged pull request with checks passed, and an open one with checks running">
</picture>

Pivot only reads: it can't merge, comment or change anything on GitHub. News shows up within seconds while Pivot is open.
**Disconnect** makes Pivot forget the app's keys. Delete the app itself in GitHub's settings.

## Work through a project

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/tasks-dark.webp">
  <img src="images/tasks-light.webp" alt="The task list of a project, grouped by track">
</picture>

Above the tasks is the **milestone** the project is heading for: the open one due first. It shows the date, how much is
done, in progress, waiting for you and still to do, and which one comes next. Press it to see only its tasks; press again for
all of them. A date that has passed turns red. Each task shows its own milestone and date.

Tasks are grouped by **track**, an optional line of work, or choose **By milestone**. Drag a row to reorder it or move it to another group. *Later*
sits at the bottom; tick **Show later and closed** for the rest.

Narrow the list with the menus on top: status, priority, milestone and label. Milestones and labels appear once a task has
one; type labels in a task's panel, separated by commas. The board has the same filter, without status, since that's its
columns.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/board-dark.webp">
  <img src="images/board-light.webp" alt="The board with one lane per track">
</picture>

A task that waits for another one says so, in the list and on the board: **Blocked by TIDE-3**. The mark goes away when that
task is done or dropped. Set what blocks what in a task's panel, under **Links**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/blocked-dark.webp">
  <img src="images/blocked-light.webp" alt="A task list where TIDE-6 is marked Blocked by TIDE-3">
</picture>

**Board** shows the same tasks by status, with lanes by track or milestone if you like. Drag a card to change its status, or
between lanes to change its track or milestone. Later and dropped tasks don't appear here.

<a class="clip" href="images/clip-board-light.mp4">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/clip-board-dark.webp">
  <img src="images/clip-board-light.webp" alt="Clip: a card dragged from Ready to Doing">
</picture>
</a>

**Tasks** in the sidebar (`g t`) shows every project at once, with the same menus. It starts with what is in Doing.
Projects on the Shelf are left out.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/alltasks-dark.webp">
  <img src="images/alltasks-light.webp" alt="The Tasks screen with the open tasks of every project">
</picture>

**Create** at the top, or `c`, adds a task or bug from anywhere:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/create-dark.webp">
  <img src="images/create-light.webp" width="520" alt="The New task dialog with a bug filled in">
</picture>

## Head for a milestone

A milestone answers "what are we heading for, and what is still in the way?" It is worth having when several tasks
must land together: a version, a launch, a decision, a day that won't move. A project that is only being tidied up doesn't
need one.

- **Say what done looks like**, in a sentence somebody could check: "Signed builds load in Logic and Reaper." Agents read it.
- **Give it a date only if there is a real one.** An experiment can head for "Keep it or drop it" with no date. A made-up date
  only teaches you to ignore the red ones.
- **Keep one or two open.** The one due first is where the project is heading. What isn't needed for it goes in the next one,
  or in Later.
- **Use tracks for kinds of work, milestones for when it's enough.** A track such as Website goes on; a milestone ends.

Add one in the **Project** tab, then put tasks in it from a task's panel, by dragging in **By milestone**, or by asking an
agent: "plan 2.0".

When it slips, there are three moves: take tasks out, move the date, or push on. The standup asks a week before.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/milestone-dark.webp">
  <img src="images/milestone-light.webp" alt="Dialog: close 2.0.0, with a place to choose for each open task, and what came out of it">
</picture>

Set it to **Done** in the Project tab when you get there. If tasks are still open, Pivot asks where each one goes: another
milestone, no milestone, or Later. One undo puts everything back. What came out of it is listed under it (choose the
milestone of a build or doc beside it in the artifacts), and [History](#one-project-or-one-task) marks the day.

## Open a task

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/task-dark.webp">
  <img src="images/task-light.webp" alt="A task open beside the list, with Done-when checks and fields">
</picture>

The milestone shows its date and progress, and **Show its tasks** lists the rest of it.

The panel holds the status (and the step and *where*, when it needs you), **Done when** checks with their evidence, links to PRs and
commits, what blocks what, the artifacts it made, and the activity: your notes and each agent's *did / found / next* log.
Press an artifact with a web address to open it, or copy its path. `j` and `k` move to the next task with the panel open.

Descriptions, notes, work logs and steps show their Markdown: bold, lists, code, tables and links. Press a description to edit
it. HTML shows as the text it is, and a picture shows as a link.

Every task has its own address, such as `/t/TIDE-12`, and so does every screen (`/p/TIDE/board`, `/history`). Paste one
into a message or a PR, bookmark it, or reload: Pivot opens the same place, after sign-in if needed. Back and Forward move
between screens and the tasks you opened. An old Jira key in the address still finds its task.

## Close work with evidence

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/evidence-dark.webp">
  <img src="images/evidence-light.webp" alt="Dialog: close TIDE-1 without evidence for 2 checks?">
</picture>

A task with Done-when checks closes cleanly once each has evidence: a link, a test run, a note. Pivot
then offers to close it, on Home and in the task's panel. Without evidence, Pivot asks
first. *Don't ask again* applies to that project; turn it back on in its **Project** tab.

Evidence for the last check, then **Close**:

<a class="clip" href="images/clip-evidence-light.mp4">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/clip-evidence-dark.webp">
  <img src="images/clip-evidence-light.webp" alt="Clip: evidence typed for the last check, then the task closed with one click">
</picture>
</a>

Dropping a task asks why, or which task replaces it. Deleting is for mistakes: undo (⌘Z) brings the task back whole,
with its notes, work log, links, blocks and place on Today. Pivot keeps a deleted task for 30 days for this, and its
[history](#see-what-changed) for good.

## Tell agents what they need to know

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-dark.webp">
  <img src="images/project-light.webp" alt="The Project tab with badge, brief, rules and milestones">
</picture>

The **Project** tab holds the brief (what and why) and rules ("never push tags without asking") that every agent session
reads first. Below are milestones, where you change a name, a date or what done looks like in place, and mark one done or
dropped. Then **places** (where the work lives, which is how an agent finds the project), artifacts and past agent sessions.
[Head for a milestone](#head-for-a-milestone) says how to use them.

**Settings → How you work** holds what's true for every project: your priorities, your work style ("small PRs, ask before
touching CI") and an optional persona. Agents get all three from `checkin` and `standup`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/workstyle-dark.webp">
  <img src="images/workstyle-light.webp" width="560" alt="Settings: persona, priorities and work style">
</picture>

## See what changed

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/river-dark.webp">
  <img src="images/river-light.webp" alt="History: a sentence with what happened since you last looked, and a lane for each project with a capsule for each agent session">
</picture>

**History** in the sidebar (`g y`) shows what your agents did, across all projects. Each project has a lane, newest on top, and
each capsule in it is one session, with its summary beside it.

- **A longer capsule** ran longer. A **hollow** one never wrapped up. A **round** one is you.
- **A dashed orange line** means that project was waiting for you, from when an agent asked until you answered.
- **The sentence on top** says what happened since you last looked. Press a part of it, such as "4 tasks finished", to see
  only the sessions it counts. Press it again to see everything.
- **Press a session** to open it, then a task to see every change to it, with before and after. Its key, such
  as TIDE-8, opens the task.
- **It updates while you watch.** New sessions drop in on top, and a session glows when its agent does something more. If you
  have scrolled down, the page goes to what is new, but not while you are still reading.
- **Copy as a question for your agent** gives you the same question to paste to an agent, for an answer in words.

Sessions from before your Pivot kept history have their summary, but not what they changed.

A session arriving while you watch:

<a class="clip" href="images/clip-live-light.mp4">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/clip-live-dark.webp">
  <img src="images/clip-live-light.webp" alt="Clip: a new agent session drops in on top of History">
</picture>
</a>

### What it cost

**Cost**, beside **Sessions** at the top of History, adds up what agent sessions cost for each project and week, over the last
eight weeks. Agents report the cost when they wrap up, if they know it, and many don't. So each total says how many
sessions it comes from ("3 of 7"), and a `?` means that sessions ran but none said.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/cost-dark.webp">
  <img src="images/cost-light.webp" alt="The Cost table: a row for each project and a column for each week">
</picture>

### One project, or one task

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/history-dark.webp">
  <img src="images/history-light.webp" alt="The History tab: changes by Claude Code and by you, under the day they happened">
</picture>

A project's **History** tab lists every change under its day: who made it (you, or which agent), and what it was before.
New changes show up as they happen.
A line marks the day a milestone was reached, how early or late, and what is in it. The sidebar's History has it too.
A task's own history folds out at the end of its panel.
Or ask an agent: "what changed on this project since Monday?"

- History starts when your Pivot is updated to a version that has it. Earlier changes weren't recorded.
- Nobody can edit it. It stays after a task or project is deleted, including the text that was in it, so don't put secrets
  in a task.
- An import from Jira is one line. Reordering and Today aren't recorded.

## Take your data with you

**Export** is in a project's **Project** tab, and in **Settings** for everything. JSON holds it all: projects, tasks, notes,
links, places, artifacts, sessions and history. CSV gives you the tasks, or the history, for a spreadsheet. The file is made in
your browser. Agent tokens and Jira credentials are never in it.

## Shelve and revive

A project is always in one stage:

| Stage | Meaning |
| --- | --- |
| **Spark** | An idea. Lives on the Ideas page until it won't leave you alone. |
| **Exploring** | Spikes and prototypes. |
| **Building** | Real work: tracks, milestones, Today. |
| **Shipped** | Out in the world and iterating. |
| **Paused** | Off the list until a wake date or condition. |
| **Abandoned** | Let go, with a reason, so future you can revive it. |
| **Retired** | Finished on purpose. Archived. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/stage-dark.webp">
  <img src="images/stage-light.webp" alt="Dialog moving a project to Paused with a reason">
</picture>

Click a project's stage to change it. Pausing needs a wake date or the condition it waits for; abandoning needs a reason.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/shelf-dark.webp">
  <img src="images/shelf-light.webp" alt="The Shelf with a paused, an abandoned and a retired project">
</picture>

Shelved projects keep everything and wait on the **Shelf** with that note. **Revive** brings one back. Deleting a project
is for mistakes: it can't be undone.

## Do anything from the keyboard

<a class="clip" href="images/clip-command-light.mp4">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/clip-command-dark.webp">
  <img src="images/clip-command-light.webp" alt="Clip: the command bar finds a task by a word in its title and opens it">
</picture>
</a>

`⌘K` (`Ctrl K`) finds tasks (by key, title or label) and projects, and runs actions. `c` makes a task, `⇧P` a project, `s` sets status, `p` priority,
and `?` lists every shortcut. `j` and `k`, or `Tab`, move through tasks and `⏎` opens the selected one. `Escape` in a
task's title, evidence, place or labels puts back what was there. In a dialog, `Tab` stays inside, and closing it returns you to where you were.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/shortcuts-dark.webp">
  <img src="images/shortcuts-light.webp" width="520" alt="The list of keyboard shortcuts that ? opens">
</picture>

**Settings → Appearance** switches between Light, Dark and System (follows your computer). It's saved per device.
The bottom of Settings shows the version you're running, with a link to the [release notes](../CHANGELOG.md).

## Connect an agent

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/connect-dark.webp">
  <img src="images/connect-light.webp" width="520" alt="Settings with a new token and the command to copy">
</picture>

**Settings → Connect an agent (MCP)** has the address to add to claude.ai, which then asks you to sign in and allow it.
For Claude Code and others it makes a token and shows the command to paste. It's shown once. Steps for each client, the tools and the ready-made skills are in [Connect your agents](agents.md).

On a hosted Free Pivot, a workspace holds 3 active projects, 300 tasks and 3 agent connections, and leaves out GitHub and
the Jira import. When something is full, Pivot says what and how to make room. Your own Pivot stack has no such limits.

## Import from Jira

Pivot only reads from Jira. Connect with a site, email and API token, choose projects, run the preview (it writes
nothing), then import. Epics become projects; stories with children become tracks. Importing again updates what earlier
imports brought in, or starts fresh if you ask. Tasks keep their Jira keys unless you tick *Give tasks their project's
key*; the old key still finds the task.

## Import from GitHub or Linear

**Import → GitHub** turns a repository's issues into tasks in a project of their own; **Import → Linear** does it for a team. Title,
text, labels, state and Linear's priority come along, and each task links back. Tick *Closed issues too* for the finished ones.
Import again to add new issues: tasks you already have stay as you left them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/import-dark.webp">
  <img src="images/import-light.webp" alt="The GitHub import with a repository filled in">
</picture>

Issues opened by people outside the GitHub repository land in **Later**, so no agent works on a stranger's words before you've read
them. Pivot only reads from GitHub and Linear, and doesn't store the token.
