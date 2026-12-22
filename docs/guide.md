# Using Pivot

A tour of the app through the moments you meet most. The screens show the demo workspace that `bun run dev` opens (from
`web`, no sign-in needed). To connect an agent, see [agents.md](agents.md). The app has the same tour under **Docs**.

## Start on Home

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/home-dark.webp">
  <img src="../web/public/docs/home-light.webp" alt="Home with Standup, Today, Needs you and Projects">
</picture>

- **Standup** lists projects idle past their window (14 days unless you change it) and paused projects whose wake date has
  come, each with a suggested move.
- **Today** holds a short *Must* and *Stretch* list. Unfinished items carry over: `↻2` means two days late. Press `t` on
  any task to add it.
- **Needs you** groups the steps only you can do by where they happen: a device, an account, or *Decide*. Tasks waiting
  for you to check the evidence sit under **Verify**.

## Work through a project

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/tasks-dark.webp">
  <img src="../web/public/docs/tasks-light.webp" alt="The task list of a project, grouped by track">
</picture>

Tasks are grouped by **track**, an optional line of work. Drag a row to reorder it or move it to another track. *Later*
sits at the bottom; tick **Show later and closed** for the rest.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/board-dark.webp">
  <img src="../web/public/docs/board-light.webp" alt="The board with one lane per track">
</picture>

**Board** shows the same tasks by status. Drag a card to change its status, or between lanes to change its track. Later and
dropped tasks don't appear here.

## Open a task

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/task-dark.webp">
  <img src="../web/public/docs/task-light.webp" alt="A task open beside the list, with Done-when checks and fields">
</picture>

The panel holds the status (and *where*, when it needs you), **Done when** checks with their evidence, links to PRs and
commits, what blocks what, and the activity: your notes and each agent's *did / found / next* log. `j` and `k` move to the
next task with the panel open.

## Close work with evidence

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/evidence-dark.webp">
  <img src="../web/public/docs/evidence-light.webp" alt="Dialog: close TIDE-1 without evidence for 2 checks?">
</picture>

A task with Done-when checks closes cleanly once each has evidence: a link, a test run, a note. Without it, Pivot asks
first. *Don't ask again* applies to that project; turn it back on in its **Project** tab.

Dropping a task asks why, or which task replaces it. Deleting is for mistakes: undo (⌘Z) brings the task back whole,
with its notes, work log, links, blocks and place on Today. Pivot keeps a deleted task for 30 days for this.

## Tell agents what they need to know

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/project-dark.webp">
  <img src="../web/public/docs/project-light.webp" alt="The Project tab with badge, brief, rules and milestones">
</picture>

The **Project** tab holds the brief (what and why) and rules ("never push tags without asking") that every agent session
reads first. Below are milestones, **places** (where the work lives, which is how an agent finds the project), artifacts and
past agent sessions.

## Shelve and revive

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/stage-dark.webp">
  <img src="../web/public/docs/stage-light.webp" alt="Dialog moving a project to Paused with a reason">
</picture>

Click a project's stage to change it. Pausing needs a wake date or the condition it waits for; abandoning needs a reason.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/shelf-dark.webp">
  <img src="../web/public/docs/shelf-light.webp" alt="The Shelf with a paused, an abandoned and a retired project">
</picture>

Shelved projects keep everything and wait on the **Shelf** with that note. **Revive** brings one back.

## Do anything from the keyboard

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/docs/command-dark.webp">
  <img src="../web/public/docs/command-light.webp" alt="The command bar showing results for release">
</picture>

`⌘K` (`Ctrl K`) finds tasks and projects and runs actions. `c` makes a task, `⇧P` a project, `s` sets status, `p` priority,
and `?` lists every shortcut.

**Settings → Appearance** switches between Light, Dark and System (follows your computer). It's saved per device.

## Connect an agent

<img src="../web/public/docs/connect-light.webp" width="520" alt="Settings with a new token and the command to copy">

**Settings → Connect an agent (MCP)** makes a token and shows the command to paste. It's shown once. Steps for each client,
the tools and the ready-made skills are in [agents.md](agents.md).

---

Screenshots come from `web/scripts/doc-shots.mjs`; run it again after a visible change.
