# Using Stephen

A tour of the app through the moments you meet most. The screens show the demo workspace. To set Stephen up, see
[Install Stephen](install.md); to connect an agent, see [Connect your agents](agents.md).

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

[The words Stephen uses](words.md) explains these and all the others, with pictures.

## Start on Home

<img src="images/home.webp" alt="Home with Standup, Today, Needs you and Projects">

What your agents do shows up here, and everywhere else in the app, within a few seconds. No reload needed. If a task arrives or moves out of sight, the page scrolls to it, unless you're typing. After Stephen itself is updated, an open tab offers to reload.

To refresh by hand, choose **Refresh** in the menu under your name, or in the command bar (⌘K). If you opened Stephen from your
Home Screen, you can also pull down at the top of a page or an open task. Both load a new version of Stephen if there is one.

- **Standup** lists projects idle past their window (14 days unless you change it) and paused projects whose wake date has
  come, each with a suggested move. It also names milestones that need a decision: late, due within 7 days with open work, with
  every task done but still open, or with its release out.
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

<img src="images/needs.webp" width="560" alt="Needs you: steps grouped under Decide, Mac and Windows laptop, then Verify and Stuck in Doing">

Answering takes one click:

<a class="clip" href="images/clip-answer.mp4">
<img src="images/clip-answer.webp" alt="Clip: a click on one of two choices, and the decision leaves Needs you">
</a>

**Since yesterday**, with each session's tasks and cost:

<img src="images/recent.webp" alt="Since yesterday: five agent sessions, each with its summary, length, cost and tasks">

## Get a notification when an agent needs you

In **Settings**, under **Notifications**, choose **Turn on here** on each computer or phone you use. You then hear about
each new step, with its text, even when Stephen is closed. Click it to open the task. On iPhone and iPad, add Stephen to your
Home Screen first. To mute a project, clear **Notify me when an agent needs me here** in its **Project** tab.

Stephen fits a phone screen: the task opens full screen, with its close button always in reach, so you can answer from there.

<p class="phones">
<img src="images/phone-home.webp" width="260" alt="Needs you on a phone">
<img src="images/phone-task.webp" width="260" alt="A decision on a phone, with a button for each choice">
</p>

## Connect GitHub

In **Settings**, under **GitHub**, choose **Connect GitHub**. GitHub asks you twice: to create an app that only you can use,
and to choose the repositories it may read. If your repositories are in an organization, say so first. Then give each project
its repository, such as `github.com/me/app`, under **Places** in its **Project** tab. (Agents add it when they check in.)

<img src="images/github.webp" width="560" alt="Settings: GitHub connected, with two repositories">

- **A task's links** say whether each pull request is a draft, open, merged or closed, and whether its checks passed.
- **Put a task's key in the title or branch**, such as "Fix the import (TIDE-12)", and the pull request links itself. If you
  remove the link, it stays removed. Pull requests from forks don't link themselves.
- **When the last open one merges**, a task in Ready or Doing moves to Verify. You still check it and close it.
  Merges from before you connected GitHub count too, for a task in Doing.
- **Needs you** lists open pull requests that ask for your review, are assigned to you, or were opened in your name with
  nobody else asked.
- **Unresolved review comments** on a pull request in your name put it there too, whoever else was asked, with how many there
  are. Resolve them on GitHub and it goes. Comments by people outside the repository don't count; those by bots do.

A task's links, with one pull request merged and one still running its checks:

<img src="images/prs.webp" width="460" alt="Links of a task: a merged pull request with checks passed, and an open one with checks running">

Stephen only reads: it can't merge, comment or change anything on GitHub. News shows up within seconds while Stephen is open.
### Wait for a build

A task can wait for a GitHub Actions workflow. In its panel, under **Wait for a build**, enter the workflow's file and the branch, tag or
commit it runs on, such as `release.yml` and `v1.4.0`. Or paste the address of one run. Agents can do it too: "This task has to
wait for the release build of v1.4.0." If the project has several repositories on GitHub, choose the one that has the workflow.

- **Until it passes**, the task shows a dashed line from release.yml to its start arrow, and agents don't get it as the next task.
- **If it fails**, a task in Ready or Doing moves to **Needs you**, with the job that failed. Run it again on GitHub, and
  the task goes back to where it was.
- **When it passes**, the files it made are listed under the task's artifacts, with the day GitHub deletes them. Stephen links to them
  and doesn't copy them.

On a branch or tag, only a run that ends after you started waiting counts. Runs from forks never do.

### Close a milestone with a release

When you publish a release on GitHub, the milestone it is named after closes: `v1.4.0` closes **1.4** or **LucidHarmony 1.4**. The
release is listed under what came out of it. If tasks are still open, the milestone stays open, and the standup on
Home offers to close it and asks where they go. Drafts and pre-releases don't count.

### Security alerts become tasks

When GitHub finds a security problem in a project's repository, Stephen makes a task for it: one for each package to update, each code scanning
rule and each leaked secret. It has the label **security** and links to the alerts.

- **Critical and high** ones go to **Ready** with that priority, and so do leaked secrets. The rest wait in **Later**.
- **When GitHub says it's fixed**, the task closes by itself, with the alert as evidence. For a leaked secret, that is when you close
  the alert on GitHub as revoked.
- **If you dismiss the alerts on GitHub**, the task is dropped with the reason you gave there. If you drop the task in Stephen, it doesn't come back for
  the same alerts, but they stay open on GitHub.

Turn on Dependabot alerts, code scanning and secret scanning in the repository's settings on GitHub. Stephen shows what they find.
With many alerts, the worst 20 come first and the others follow on later days. Findings that aren't about security make no tasks.

### If something is missing

**If Settings says the app may not read something**, it was made before Stephen asked for that. Choose **Reconnect**: GitHub makes
a new app and asks for its repositories again, and your links stay. Then delete the old app on GitHub. Until you do, what worked
before keeps working.

GitHub's form lists what the app may read. **Contents** is there for releases, because GitHub has no permission for those alone.
It covers code too, but Stephen has no request that reads code.

**Disconnect** makes Stephen forget the app's keys. Delete the app itself in GitHub's settings.

**If you rename a repository on GitHub**, its pull requests and the links on your tasks follow the next time Stephen reads
GitHub. History says so. The address under **Places** stays as it was and keeps working. You can add the new one, but open
Stephen once after the rename before you remove the old one.

## Work through a project

<img src="images/tasks.webp" alt="The task list of a project, grouped by track">

Above the tasks is the **milestone** the project is heading for: the open one due first. It shows the date, how much is
done, in progress, waiting for you and still to do, and which one comes next. Press it to see only its tasks; press again for
all of them. A date that has passed turns red. Each task shows its own milestone and date.

Tasks are grouped by **track**, an optional line of work, or choose **By milestone**. Drag a row to reorder it or move it to another group. *Later*
sits at the bottom; tick **Show later and closed** for the rest.

Narrow the list with the menus on top: status, priority, milestone and label. Milestones and labels appear once a task has
one; type labels in a task's panel, separated by commas. The board has the same filter, without status, since that's its
columns.

<img src="images/board.webp" alt="The board with one lane per track">

A task that waits for something shows it as a small drawing, in the list and on the board, with a dot and a line for each thing:

- **Lines into an arrow** are the tasks and [builds](#wait-for-a-build) it waits for. The arrow fills when it can start.
- **Lines that split and meet at a ring** are its own [Done-when checks](#close-work-with-evidence). The ring fills when it can
  close.
- **A dashed line** isn't in yet, and a **solid green** one is. A **blue dot with a ring** is under way. An **orange** one needs
  you, and a **red cross** failed.

The words beside it name only what is in the way, such as TIDE-3. Open the task to see all of it, line by line. Set what waits
for what in a task's panel, under **Links** or **Wait for a build**.

<img src="images/blocked.webp" alt="A task list: lines from what TIDE-6 waits for join at an arrow, one with a red cross, and TIDE-4 waits for ci.yml">

<img src="images/waits.webp" width="460" alt="TIDE-6 open: before it can start, two tasks, a failed build and a passed one, each with a line to the arrow">

**Board** shows the same tasks by status, with lanes by track or milestone if you like. Drag a card to change its status, or
between lanes to change its track or milestone. Later and dropped tasks don't appear here. With a filter on, only lanes with a
matching task show. On a phone, lanes also leave out the statuses that have no task.

<a class="clip" href="images/clip-board.mp4">
<img src="images/clip-board.webp" alt="Clip: a card dragged from Ready to Doing">
</a>

**Tasks** in the sidebar (`g t`) shows every project at once, with the same menus. It starts with what is in Doing.
Projects on the Shelf are left out.

<img src="images/alltasks.webp" alt="The Tasks screen with the open tasks of every project">

**Create** at the top, or `c`, adds a task or bug from anywhere:

<img src="images/create.webp" width="520" alt="The New task dialog with a bug filled in">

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

<img src="images/milestone.webp" alt="Dialog: close 2.0.0, with a place to choose for each open task, and what came out of it">

Set it to **Done** in the Project tab when you get there, or let [a release on GitHub](#close-a-milestone-with-a-release) close it. If tasks are still open, Stephen asks where each one goes: another
milestone, no milestone, or Later. One undo puts everything back. What came out of it is listed under it (choose the
milestone of a build or doc beside it in the artifacts), and [History](#one-project-or-one-task) marks the day.

## Open a task

<img src="images/task.webp" alt="A task open beside the list, with Done-when checks and fields">

The milestone shows its date and progress, and **Show its tasks** lists the rest of it.

The panel holds the status (and the step and *where*, when it needs you), **Done when** checks with their evidence, links to PRs and
commits, what blocks what, the artifacts it made, and the activity: your notes and each agent's *did / found / next* log.
Press an artifact with a web address to open it, or copy its path. `j` and `k` move to the next task with the panel open.

Descriptions, notes, work logs and steps show their Markdown: bold, lists, code, tables and links. Press a description to edit
it. HTML shows as the text it is, and a picture shows as a link.

Every task has its own address, such as `/t/TIDE-12`, and so does every screen (`/p/TIDE/board`, `/history`). Paste one
into a message or a PR, bookmark it, or reload: Stephen opens the same place, after sign-in if needed. Back and Forward move
between screens and the tasks you opened. An old Jira key in the address still finds its task.

## Close work with evidence

<img src="images/evidence.webp" alt="Dialog: close TIDE-1 without evidence for 2 checks?">

A task with Done-when checks closes cleanly once each has evidence: a link, a test run, a note. Stephen
then offers to close it, on Home and in the task's panel. Without evidence, Stephen asks
first. *Don't ask again* applies to that project; turn it back on in its **Project** tab.

Evidence for the last check, then **Close**:

<a class="clip" href="images/clip-evidence.mp4">
<img src="images/clip-evidence.webp" alt="Clip: evidence typed for the last check, then the task closed with one click">
</a>

Dropping a task asks why, or which task replaces it. Deleting is for mistakes: undo (⌘Z) brings the task back whole,
with its notes, work log, links, blocks and place on Today. Stephen keeps a deleted task for 30 days for this, and its
[history](#see-what-changed) for good.

## Tell agents what they need to know

<img src="images/project.webp" alt="The Project tab with badge, brief, rules and milestones">

The **Project** tab holds the brief (what and why) and rules ("never push tags without asking") that every agent session
reads first. Below are milestones, where you change a name, a date or what done looks like in place, and mark one done or
dropped. Then **places** (where the work lives, which is how an agent finds the project), artifacts and past agent sessions.
[Head for a milestone](#head-for-a-milestone) says how to use them.

**Settings → How you work** holds what's true for every project: your priorities, your work style ("small PRs, ask before
touching CI") and an optional persona. Agents get all three from `checkin` and `standup`.

<img src="images/workstyle.webp" width="560" alt="Settings: persona, priorities and work style">

## See what changed

<img src="images/river.webp" alt="History: a sentence with what happened since you last looked, and a lane for each project with a capsule for each agent session">

**History** in the sidebar (`g y`) shows what your agents did, across all projects. Each project has a lane, newest on top, and
each capsule in it is one session, with its summary beside it.

- **A longer capsule** ran longer. One **with a ring** is still running. A **hollow** one never wrapped up. A **round** one is you.
- **A dashed orange line** means that project was waiting for you, from when an agent asked until you answered.
- **The sentence on top** says what happened since you last looked. Press a part of it, such as "4 tasks finished", to see
  only the sessions it counts. Press it again to see everything.
- **Press a session** to open it, then a task to see every change to it, with before and after. Its key, such
  as TIDE-8, opens the task.
- **It updates while you watch.** New sessions drop in on top, and a session glows when its agent does something more. If you
  have scrolled down, the page goes to what is new, but not while you are still reading.
- **Copy as a question for your agent** gives you the same question to paste to an agent, for an answer in words.

Sessions from before your Stephen kept history have their summary, but not what they changed.

A session arriving while you watch:

<a class="clip" href="images/clip-live.mp4">
<img src="images/clip-live.webp" alt="Clip: a new agent session drops in on top of History">
</a>

### What it cost

**Cost**, beside **Sessions** at the top of History, adds up what agent sessions cost for each project and week, over the last
eight weeks. Agents report the cost when they wrap up, if they know it, and many don't. So each total says how many
sessions it comes from ("3 of 7"), and a `?` means that sessions ran but none said.

<img src="images/cost.webp" alt="The Cost table: a row for each project and a column for each week">

### One project, or one task

<img src="images/history.webp" alt="The History tab: changes by Claude Code and by you, under the day they happened">

A project's **History** tab lists every change under its day: who made it (you, or which agent), and what it was before.
New changes show up as they happen.
A line marks the day a milestone was reached, how early or late, and what is in it. The sidebar's History has it too.
A task's own history folds out at the end of its panel.
Or ask an agent: "what changed on this project since Monday?"

- History starts when your Stephen is updated to a version that has it. Earlier changes weren't recorded.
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

<img src="images/stage.webp" alt="Dialog moving a project to Paused with a reason">

Click a project's stage to change it. Pausing needs a wake date or the condition it waits for; abandoning needs a reason.

<img src="images/shelf.webp" alt="The Shelf with a paused, an abandoned and a retired project">

Shelved projects keep everything and wait on the **Shelf** with that note. **Revive** brings one back. Deleting a project
is for mistakes: it can't be undone.

## Do anything from the keyboard

<a class="clip" href="images/clip-command.mp4">
<img src="images/clip-command.webp" alt="Clip: the command bar finds a task by a word in its title and opens it">
</a>

`⌘K` (`Ctrl K`) finds tasks (by key, title or label) and projects, and runs actions. `c` makes a task, `⇧P` a project, `s` sets status, `p` priority,
and `?` lists every shortcut. `j` and `k`, or `Tab`, move through tasks and `⏎` opens the selected one. `Escape` in a
task's title, evidence, place or labels puts back what was there. In a dialog, `Tab` stays inside, and closing it returns you to where you were.

`⏎` on the task that is already open moves into its panel, and `Escape` closes it and returns to the task. In **Done when**, `Tab` goes from one
evidence box to the next; `⌘⌫` (`Ctrl Backspace`) in an empty box removes its check. In a menu, or among stages and badge colours, use the arrow keys.

<img src="images/shortcuts.webp" width="520" alt="The list of keyboard shortcuts that ? opens">

**Settings → Appearance** switches between Light, Dark and System (follows your computer). It's saved per device.
The bottom of Settings shows the version you're running, with a link to the [release notes](../CHANGELOG.md).

## Connect an agent

<img src="images/connect.webp" width="520" alt="Settings with a new token and the command to copy">

**Settings → Connect an agent (MCP)** has the address to add to claude.ai, which then asks you to sign in and allow it.
For Claude Code and others it makes a token and shows the command to paste. It's shown once. Steps for each client, the tools and the ready-made skills are in [Connect your agents](agents.md).

On a hosted Free Stephen, a workspace holds 3 active projects, 300 tasks and 3 agent connections, and leaves out GitHub and
the Jira import. When something is full, Stephen says what and how to make room. Your own Stephen stack has no such limits.

## Import from Jira

Stephen only reads from Jira. Connect with a site, email and API token, choose projects, run the preview (it writes
nothing), then import. Epics become projects; stories with children become tracks. Importing again updates what earlier
imports brought in, or starts fresh if you ask. Tasks keep their Jira keys unless you tick *Give tasks their project's
key*; the old key still finds the task.

## Import from GitHub or Linear

**Import → GitHub** turns a repository's issues into tasks in a project of their own; **Import → Linear** does it for a team. Title,
text, labels, state and Linear's priority come along, and each task links back. Tick *Closed issues too* for the finished ones.
Import again to add new issues: tasks you already have stay as you left them.

<img src="images/import.webp" alt="The GitHub import with a repository filled in">

Issues opened by people outside the GitHub repository land in **Later**, so no agent works on a stranger's words before you've read
them. Stephen only reads from GitHub and Linear, and doesn't store the token.
