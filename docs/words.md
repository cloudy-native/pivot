# The words Stephen uses

Every noun you meet in the app, in these docs and in what your agent tells you. For a tour of the app itself, see
[Using Stephen](guide.md).

## At a glance

<img src="images/words-project.webp" alt="The task list of a project, with seven things numbered">

1. [Project](#project): Tidepool synth, with its badge TS
2. [Stage](#stage): Shipped
3. [Track](#track): Plugin
4. [Bug](#task-and-bug): TIDE-1, with a red mark
5. [Task](#task-and-bug): TIDE-3, with a blue mark
6. [Milestone](#milestone): 2.0.0
7. [Status](#status): Doing

One line holds it together: a **workspace** has **projects**, a project has **tasks**, and an agent works on them in
**sessions**. Everything else is optional.

## What you organize

### Workspace

Everything in your account: all your projects and settings, and your agents' access. Each account has one of its own, which no other account
can see.

### Project

One thing you are making, such as an app, a book or an experiment. It has a **key** (TIDE), which starts the key of each of
its tasks (TIDE-12), and a two-letter **badge** in a colour you pick.

Two texts in it are for your agents, who read them at the start of every session:

- **Brief**: what it is and why.
- **Rules**: what agents must always or never do here, such as "never push tags without asking".

*Not the same as* a repository. A project can have several, or none. They are its [places](#place).

### Stage

How serious a project is right now. It is always in one:

| Stage | Meaning | Where you find it |
| --- | --- | --- |
| **Spark** | An idea, one line is enough | Ideas |
| **Exploring** | Trying it out | Home |
| **Building** | Real work | Home |
| **Shipped** | Out in the world, still getting better | Home |
| **Paused** | Coming back, on a date or when something happens | Shelf |
| **Abandoned** | Let go, with the reason | Shelf |
| **Retired** | Finished on purpose | Shelf |

*Not the same as* status, which is about one task.

### Idea

A project in the Spark stage. "Idea" and "spark" mean the same thing.

### Shelf

Where paused, abandoned and retired projects wait. They keep everything, and **Revive** brings one back.

### Track

A line of work inside a project, such as "Plugin" or "Website". Use tracks when one list gets confusing, and none until then.

*Not the same as* a milestone. A track says which part, a milestone says by when.

### Milestone

What a project is heading for, such as "2.0.0" or "Launch week", with a sentence for what done looks like and a date if
there is a real one. Tasks from any track can count toward it. The open one due first shows above the project's tasks, and
**Coming up** on Home shows the next one of each project:

<img src="images/words-coming.webp" width="480" alt="Coming up: Order the print in 6 days, 2.0.0 in 20 days, and Keep it or drop it with no date, each with its progress">

A milestone ends, by being done or dropped. A release on GitHub can close it. [Head for a milestone](guide.md#head-for-a-milestone) says when one is worth having.

### Task and Bug

One piece of work that an agent or you can finish. A **bug** is a task about something broken. They work the same way.

Its **key**, such as TIDE-12, is how you and your agents name it, in chat, a branch or a pull request title.

### Status

Where a task stands:

| Status | Meaning |
| --- | --- |
| **Later** | Not now |
| **Ready** | An agent can pick it up |
| **Doing** | Somebody is on it |
| **Needs you** | It waits for a step only you can do |
| **Verify** | The work is done and the proof is to be checked |
| **Done** | Finished |
| **Dropped** | Won't happen, with the reason or the task that replaces it |

### Blocked by

A task that can't start before another one is finished, or before a build has passed. Stephen draws a line from each one it waits for to an arrow, which
fills when the task can start, and leaves the task out when an agent asks what is next.

*Not the same as* Needs you. Blocked waits for a task or a build, Needs you waits for a person.

### Build

A GitHub Actions workflow that a task waits for, such as `release.yml` on `v1.4.0`. It is waiting, running, passed or failed. If it
fails, the task goes to Needs you.

*Not the same as* an artifact. The build is the run on GitHub, and the files it made become the task's artifacts.

## What passes between you and your agents

<img src="images/words-task.webp" width="520" alt="A task panel with five things numbered">

1. [Needs you](#needs-you): The task's status
2. [Where](#needs-you): Windows laptop
3. [Step](#needs-you): Install the release build and open it in Reaper
4. [Check](#done-when): macOS regression check passes
5. [Evidence](#evidence): CI run 4312: 212 tests passed

### Needs you

A task that an agent handed to you. It says the **step** (what to do or decide) and **where** you do it: a device, an account,
or *Decide* for a decision, which can have a button for each choice. Your **answer** makes the task Ready again, and the next
session reads it.

### Done when

The task's **checks**: what has to be true before it counts as done. "Loads in Reaper on Windows" is a good one. "Works" is not,
because nobody can show it.

### Evidence

The proof for one check: a link, a test run, a screenshot, a sentence. A task whose checks all have evidence can be closed.

### Work log and note

An agent writes in the **work log**: what it did, what it found, what comes next. You write **notes**. Both are under
Activity in the task.

<img src="images/words-log.webp" width="520" alt="Activity in a task: an entry in the agent work log with Did, Found and Next, and a note">

### Link

A pull request, commit, branch, document or page that belongs to a task.

*Not the same as* an artifact. A link says where the work happened, an artifact is what came out of it.

## Where the work lives, and what comes out

### Place

Where a project's work lives: a git remote, a folder on each of your devices, a synced folder, cloud storage, a live site. An
agent finds its project by place: the repository it is in, or the folder.

<img src="images/words-places.webp" width="620" alt="The places of a project: a git remote, a local folder on two devices, cloud storage, a synced folder and a site">

### Artifact

Something the work produced that you will want to find again: a build, a document, a video, a site, a dataset. It says where it is,
which task made it, and when it expires if it does.

<img src="images/words-artifacts.webp" width="620" alt="The artifacts of a project: a build, a video and a doc">

## Who works, and when

### Agent

An AI tool that you connected, such as Claude Code, Cursor or Codex. Stephen itself runs no AI. It keeps what your agents and you
write in it.

### Skill

A short set of instructions that teaches an agent one routine, such as the standup. Skills are installed in the agent, not
in Stephen. See [Agent skills](../skills).

### Session

One stretch of work by one agent. It starts when the agent **checks in**, which gives it the project's brief and rules and what you answered. It
ends when the agent **wraps up**, with a summary and what it cost. A session that never wrapped up shows as hollow in History.

<img src="images/words-sessions.webp" width="620" alt="Agent sessions of a project: one running, one finished with a summary and cost">

### Claim

A session that starts a task holds it, so two agents don't do the same work. Another agent that wants it is told who has it, and
takes over only if you say so. The claim ends when the session wraps up, or after an hour without work on the task.

### Token

What an agent shows to get into your Stephen, made in Settings. Agents that can open a browser, such as claude.ai, sign in instead.

## Your day

### Today

A short plan: at most a few **Must** and a few **Stretch** tasks. What isn't finished **carries over** to the next day, and `↻2` means it
has slipped twice.

<img src="images/words-today.webp" width="560" alt="Today with two Must tasks, one of them carried over twice, and one Stretch task">

### Standup

What deserves a decision today: projects that went quiet and paused ones that are due back. It is at the top of Home, and the
[standup skill](../skills) goes through it with you in your agent.

### Idle window

How many days a project may be quiet before the standup asks about it: 14, unless you change it.

### History

Every change in Stephen, with who made it and what was there before. You can read it but not edit it.
