# Projects and tasks

How to find your way through the tasks of a project, see what one is waiting for, and finish it with evidence.

## See the tasks of a project

<img src="images/tasks.webp" alt="The task list of a project, grouped by track">

Above the tasks is the **milestone** the project is heading for: the open one due first. It shows the date, how much is
done, in progress, waiting for you and still to do, and which one comes next. Press it to see only its tasks; press again for
all of them. A date that has passed turns red. Each task shows its own milestone and date.

Tasks are grouped by **track**, an optional line of work, or choose **By milestone**. Drag a row to reorder it or move it to another group. *Later*
sits at the bottom; tick **Show later, done and dropped** for the rest.

Narrow the list with the menus on top: status, priority, milestone and label. Milestones and labels appear once a task has
one; type labels in a task's panel, separated by commas. The board has the same filter, without status, since that's its
columns.

## Use the board

<img src="images/board.webp" alt="The board with one lane per track">

**Board** shows a project's tasks by status, with lanes by track or milestone if you like. Drag a card to change its status, or
between lanes to change its track or milestone. Later and dropped tasks don't appear here. With a filter on, only lanes with a
matching task show. On a phone, lanes also leave out the statuses that have no task.

<a class="clip" href="images/clip-board.mp4">
<img src="images/clip-board.webp" alt="Clip: a card dragged from Ready to Doing">
</a>

## See every project at once

**Tasks** in the sidebar (`g t`) shows every project at once, with the same menus. It starts with what is in Doing.
Projects on the Shelf are left out.

<img src="images/alltasks.webp" alt="The Tasks screen with the open tasks of every project">

## Add a task

**Create** at the top, or `c`, adds a task or bug from anywhere:

<img src="images/create.webp" width="520" alt="The New task dialog with a bug filled in">

## Open a task

<img src="images/task.webp" alt="A task open beside the list, with Done-when checks and fields">

The milestone shows its date and progress, and **Show its tasks** lists the rest of it.

The panel holds the status (and the step and *where*, when it needs you), **Done when** checks with their evidence, links to PRs and
commits, what blocks what, the artifacts it made, and the activity: your notes and each agent's *did / found / next* log.
Press the **+** beside **Links** to add a pull request, another link such as a commit or doc, or to say what the task waits for.
Paste the address of a GitHub Actions run there and the task waits for that build, if GitHub is connected.
Press an artifact with a web address to open it, or copy its path. `j` and `k` move to the next task with the panel open.

Descriptions, notes, work logs and steps show their Markdown: bold, lists, code, tables and links. Press a description to edit
it. HTML shows as the text it is, and a picture shows as a link.

Every task has its own address, such as `/t/TIDE-12`, and so does every screen (`/p/TIDE/board`, `/history`). Paste one
into a message or a PR, bookmark it, or reload: Stephen opens the same place, after sign-in if needed. Back and Forward move
between screens and the tasks you opened. An old Jira key in the address still finds its task.

## See what a task waits for

A task that waits for something shows it as a small drawing, in the list and on the board, with a dot and a line for each thing:

- **Lines into an arrow** are the tasks and [builds](github-cases.md#a-task-waits-for-a-build) it waits for. The arrow fills when it can start.
- **Lines that split and meet at a ring** are its own [Done-when checks](#finish-work-with-evidence). The ring fills when it is
  ready for Done.
- **A dashed line** isn't in yet, and a **solid green** one is. A **blue dot with a ring** is under way. An **orange** one needs
  you, and a **red cross** failed.

The words beside it name only what is in the way, such as TIDE-3. Open the task to see all of it, line by line. Set what waits
for what in a task's panel, with the **+** beside **Links**: **Blocked by a task**, **Blocks a task** or **Wait for a build**.

<img src="images/blocked.webp" alt="A task list: lines from what TIDE-6 waits for join at an arrow, one with a red cross, and TIDE-4 waits for ci.yml">

<img src="images/waits.webp" width="460" alt="TIDE-6 open: before it can start, two tasks, a failed build and a passed one, each with a line to the arrow">

## Finish work with evidence

<img src="images/evidence.webp" alt="Dialog: mark TIDE-1 Done without evidence for 2 checks?">

**→ Done** finishes a task in one click, from Home, from the open task, or from its card on the board (point at the card to see the button). A task without
Done-when checks has the button all along. One with checks gets it once each has evidence: a link, a test run, a note.
Setting the status to Done without evidence works too, but Stephen asks first. *Don't ask again* applies to that project; turn it back on in its **Project** tab.

Evidence for the last check, then **→ Done**:

<a class="clip" href="images/clip-evidence.mp4">
<img src="images/clip-evidence.webp" alt="Clip: evidence typed for the last check, then the task moved to Done with one click">
</a>

Dropping a task asks why, or which task replaces it. Deleting is for mistakes: undo (⌘Z) brings the task back whole,
with its notes, work log, links, blocks and place on Today. Stephen keeps a deleted task for 30 days for this, and its
[history](history.md) for good.

## Tell agents what they need to know

<img src="images/project.webp" alt="The Project tab with badge, brief, rules and milestones">

The **Project** tab holds the brief (what and why) and rules ("never push tags without asking") that every agent session
reads first. Below are milestones, where you change a name, a date or what done looks like in place, and mark one done or
dropped. Then **places** (where the work lives, which is how an agent finds the project), artifacts and past agent sessions.
[Milestones](milestones.md) says how to use them.

**Settings → How you work** holds what's true for every project: your priorities, your work style ("small PRs, ask before
touching CI") and an optional persona. Agents get all three from `checkin` and `standup`.

<img src="images/workstyle.webp" width="560" alt="Settings: persona, priorities and work style">
