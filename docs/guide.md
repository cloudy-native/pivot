# Using Stephen

What Stephen is made of, and the screen you start on. The pictures show the demo workspace. To set Stephen up, see
[Install Stephen](install.md).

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
  Tasks waiting for you to check the evidence sit under **Verify**. **→ Done** finishes
  one from there, once every check has evidence or if it has no checks. Today and Stuck in Doing have the button too.
- **Pull requests to review or merge** shows up there too once [GitHub is connected](github.md).
- **Stuck in Doing** lists tasks nobody has touched for 3 days.
- **Since yesterday** lists each agent session since yesterday morning: its summary, how long it ran, the tasks it touched
  and what it cost, if the agent said. Press a task to open it. [History](history.md) goes further back.

**Needs you**, with a decision, a step on the Mac and one on the Windows laptop:

<img src="images/needs.webp" width="560" alt="Needs you: steps grouped under Decide, Mac and Windows laptop, then Verify and Stuck in Doing">

Answering takes one click:

<a class="clip" href="images/clip-answer.mp4">
<img src="images/clip-answer.webp" alt="Clip: a click on one of two choices, and the decision leaves Needs you">
</a>

**Since yesterday**, with each session's tasks and cost:

<img src="images/recent.webp" alt="Since yesterday: five agent sessions, each with its summary, length, cost and tasks">

## Connect an agent

<img src="images/connect.webp" width="520" alt="Settings with a new token and the command to copy">

**Settings → Connect an agent (MCP)** has the address to add to claude.ai, which then asks you to sign in and allow it.
For Claude Code and others it makes a token and shows the command to paste. It's shown once. Steps for each client and the ready-made skills are in [Connect your agents](agents.md).

On a hosted Free Stephen, a workspace holds 3 active projects, 300 tasks and 3 agent connections, and leaves out GitHub and
the Jira import. When something is full, Stephen says what and how to make room. Your own Stephen stack has no such limits.

## Where to go next

| To | Read |
| --- | --- |
| Find, open and finish tasks | [Projects and tasks](tasks.md) |
| Head for a version or a day | [Milestones](milestones.md) |
| Park an idea, or pause a project | [Ideas, stages and the Shelf](stages.md) |
| See what your agents did, and what it cost | [History and cost](history.md) |
| Hear when an agent needs you | [Phone, notifications and keyboard](devices.md) |
| Bring work in, or take it out | [Import and export](import-export.md) |
| See pull requests, builds and releases on tasks | [Connect GitHub](github.md) |
| Know who does what when something happens on GitHub | [GitHub, case by case](github-cases.md) |
| Get something working again | [Fix a problem](troubleshooting.md) |
