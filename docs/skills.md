# Agent skills by example

A skill teaches your agent one routine. Pivot has 14, and this page shows one conversation for each, with what Pivot looks like
afterwards.

The conversations are made up, around the demo projects, and shortened. Your agent finds its own words. What it does in Pivot, and
what it asks you before it does it, is what the skill tells it.

To get them, see [Install the skills](agents.md#install-the-skills). Then say something close to the first line of an example, or
call the skill by name, such as `/pivot-standup` in Claude Code.

| When | Skills |
| --- | --- |
| Every day | [standup](#pivot-standup), [plan-day](#pivot-plan-day), [needs-you](#pivot-needs-you) |
| Every session | [checkin](#pivot-checkin), [capture](#pivot-capture), [verify-task](#pivot-verify-task), [wrap-up](#pivot-wrap-up) |
| Now and then | [whats-changed](#pivot-whats-changed), [weekly-review](#pivot-weekly-review), [milestone](#pivot-milestone), [triage-ideas](#pivot-triage-ideas) |
| For a project | [new-project](#pivot-new-project), [shelve-project](#pivot-shelve-project), [revive-project](#pivot-revive-project) |

## Every day

### pivot-standup

What waits for you, what got stuck and what went quiet, across all projects. It asks about each, and changes nothing until you
answer.

> **You:** run my standup
>
> **Agent:** **Needs you.** Decide: TIDE-13, the store listing's opening line. Mac: TIDE-5. Windows laptop: TIDE-1.
>
> **To verify.** TIDE-8, one check still lacks evidence.
> **Due soon.** Family photo book: "Order the print" is in 6 days with 3 tasks open, and the project has been idle for 19 days.
>
> First, TIDE-13: "Patches that surprise you", or "A synth that writes its own patches"?
>
> **You:** the second
>
> **Agent:** And the photo book: push on, move the print date, or pause it?
>
> **You:** pause it till february and print by the 15th, we're waiting for the holiday photos
>
> **Agent:** Done. Your answer is on TIDE-13, so an agent can pick it up, and the photo book wakes on February 1, with the print due on February 15. First for you today: TIDE-1, on the Windows laptop.

Home afterwards. The decision and the photo book are gone from it:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-standup-dark.webp">
  <img src="images/skill-standup-light.webp" alt="Home without the Standup box: Today, Coming up, and two steps left under Needs you">
</picture>

### pivot-plan-day

At most three Must and three Stretch, starting with what slipped.

> **You:** plan my day
>
> **Agent:** Anything fixed today: a deadline, a meeting, a project you want to push?
>
> **You:** I want the release builds out
>
> **Agent:** **Must:** TIDE-1, because the release waits for it (carried 2 days). TIDE-3, the builds themselves.
>
> **Stretch:** TIDE-6, the release test plan. RECIPE-3, keep or shelve the recipe agent.
>
> Save it?
>
> **You:** yes
>
> **Agent:** Saved. Must: TIDE-1, TIDE-3.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-plan-day-dark.webp">
  <img src="images/skill-plan-day-light.webp" width="560" alt="Today with two Must and two Stretch tasks">
</picture>

### pivot-needs-you

The steps only you can do, one place at a time. Say where you are.

> **You:** I'm on the Mac, what do you need from me?
>
> **Agent:** One step here. TIDE-5: open the 2.0 build in Logic and Reaper and play a preset. Done, skip for now, or no longer needed?
>
> **You:** done, plays in both
>
> **Agent:** Recorded, and TIDE-5 is Ready again. One step left on the Windows laptop, and two decisions.

The next session that takes the task sees your answer:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-needs-you-dark.webp">
  <img src="images/skill-needs-you-light.webp" width="520" alt="TIDE-5, Ready again, with the line: You answered: Done. Plays in Logic and in Reaper.">
</picture>

## Every session

### pivot-checkin

The start of a session. The agent finds the project by its repository, reads the brief and rules, and picks a task with you.

> **You:** check in
>
> **Agent:** Tidepool synth. Last session: the DLL loads late now, rc1 is built, and the check in Reaper is yours. It's heading for 2.0.0: 20 days left, 2 of 9 done.
>
> Ready: TIDE-6 release test plan, TIDE-4 wrong install folder, TIDE-12 new screenshots for the docs. Pick one of these, continue TIDE-3, or something else?
>
> **You:** the screenshots
>
> **Agent:** TIDE-12 is mine and in Doing. I'll batch the CI runs, as your rules say.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-checkin-dark.webp">
  <img src="images/skill-checkin-light.webp" alt="The Website track, with TIDE-12 in Doing">
</picture>

### pivot-capture

A sentence in, a task out, in the right project. It asks at most one question.

> **You:** log a bug: exporting a preset crashes when its name has a slash
>
> **Agent:** TIDE-18, "Preset names with a slash crash the export", in Tidepool synth under Plugin.

It proposes the checks from what you said:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-capture-dark.webp">
  <img src="images/skill-capture-light.webp" width="520" alt="TIDE-18, a bug with two Done-when checks">
</picture>

"Idea: a lamp that follows the tide" makes an [idea](words.md#idea) instead.

### pivot-verify-task

Goes through the checks and closes the task only with proof it has seen.

> **You:** is TIDE-8 done?
>
> **Agent:** Two checks. The first has evidence: ten generations, all different. The second, "Unit test added", has none, so I ran it: `cargo test sampler`, 14 passed, in PR 47.
>
> Both have evidence now. TIDE-8 is closed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-verify-task-dark.webp">
  <img src="images/skill-verify-task-light.webp" width="520" alt="TIDE-8, Done, with evidence for both checks">
</picture>

If a check fails, the task stays open and it tells you which. If only you can check, it becomes a step under Needs you.

### pivot-wrap-up

The end of a session. The log, links and next step go into Pivot, so the next session can start cold.

> **You:** wrap up
>
> **Agent:** I'll record: 14 of 20 screenshots taken, PR 52 linked, next are the patch generator pages. Anything I missed?
>
> Tomorrow: Must TIDE-12, Stretch TIDE-6. OK?
>
> **You:** fine
>
> **Agent:** Wrapped up. Waiting for you: TIDE-1 on the Windows laptop.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-wrap-up-dark.webp">
  <img src="images/skill-wrap-up-light.webp" width="620" alt="Agent sessions: the one that just ended, with its summary and cost">
</picture>

## Now and then

### pivot-whats-changed

What happened, who did it and why. It only reads.

> **You:** what got finished since I last looked?
>
> **Agent:** Four tasks, in three projects, all by Claude Code:
>
> - TIDE-8, identical patches. Ten generations now give ten results.
> - TIDE-3, signed release builds. 2.0.0-rc2 is out for Windows and macOS.
> - POD-1, podcasts with transcripts. Three of five have them.
> - RECIPE-2, dinner plans. Six of seven use only what is in the fridge.
>
> Three things wait for you, the check on the Mac, TIDE-5, the longest.

The same question in the app's History, by pressing "4 tasks finished":

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-whats-changed-dark.webp">
  <img src="images/skill-whats-changed-light.webp" alt="History, showing only the sessions that finished a task">
</picture>

Also try "who changed the priority of TIDE-3?" or "did an agent delete anything this week?".

### pivot-weekly-review

Every project once, then the focus for next week.

> **You:** weekly review
>
> **Agent:** **Tidepool synth**, Shipped. Two done this week. The editor that fits small screens matters most. 2.0.0 is 20 days away with 7 tasks open. That is tight: move the date, cut scope, or push harder?
>
> **You:** cut scope, the new screenshots can wait
>
> **Agent:** TIDE-12 is in Later.
>
> **Recipe agent**, Exploring. The dinner plans work. Still exploring, or building it for real?
>
> **You:** building
>
> **Agent:** Moved. What are the 1 to 3 projects for next week?
>
> **You:** tidepool, then recipe

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-weekly-review-dark.webp">
  <img src="images/skill-weekly-review-light.webp" alt="Projects on Home, with Recipe agent now in Building">
</picture>

### pivot-milestone

Plans a version, a launch or a deadline, says whether it holds, or closes it. This is the middle one.

> **You:** are we on track for 2.0?
>
> **Agent:** 20 days to January 13, 2 of 9 done.
>
> - Three wait for you: TIDE-1 on the Windows laptop, TIDE-5 on the Mac, and TIDE-13, a decision.
> - TIDE-3, the signed builds, is in Doing. Nothing is blocked.
> - It holds if you get to the laptop and the Mac this week. The release test plan can't mean much before that.
>
> If you want room: take the screenshots out (TIDE-12), move the date, or push on?
>
> **You:** screenshots can go with the launch
>
> **Agent:** TIDE-12 is in Launch week. 2.0.0 has 6 tasks left.

The project's tasks by milestone afterwards:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-milestone-dark.webp">
  <img src="images/skill-milestone-light.webp" alt="Tidepool synth's tasks grouped by milestone, with TIDE-12 now under Launch week">
</picture>

Also try "plan 2.1", which asks what done looks like and which tasks are in, or "we shipped 2.0", which asks where the open
tasks go. [Head for a milestone](guide.md#head-for-a-milestone) shows the same in the app.

### pivot-triage-ideas

One idea at a time: explore it, fold it into a project, keep it, or let it go.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-triage-ideas-dark.webp">
  <img src="images/skill-triage-ideas-light.webp" alt="The Ideas page with four ideas, before the triage">
</picture>

> **You:** triage my ideas
>
> **Agent:** "Tab museum", 74 days old: "Something with old browser tabs." I suggest letting it go. Why, in one line?
>
> **You:** never knew what it was
>
> **Agent:** Gone, with that reason. "Patch of the day", 12 days old. It uses the patch generator, so I suggest folding it into Tidepool synth.
>
> **You:** yes
>
> **Agent:** Folded in. "Tide lamp", 5 days old. Keep it?
>
> **You:** keep, and the podcast one too
>
> **Agent:** One let go, one folded in, two kept.

An idea you let go waits on the [Shelf](words.md#shelf), in case you change your mind.

## For a project

### pivot-new-project

A short interview. It writes the brief, rules, places and first tasks, so you don't have to.

> **You:** start tracking my trip planner
>
> **Agent:** In two sentences, what is it and who is it for?
>
> **You:** plans a weekend by train from a budget and a mood. for me and two friends
>
> **Agent:** What would make the first version done?
>
> **You:** three plans for one real weekend, with prices that check out. by march
>
> **Agent:** Rules, from your README: run `bun test` before every pull request. Anything agents should never do?
>
> **You:** never book or pay for anything. ask before adding a paid api
>
> **Agent:** Set up, with this repository and folder as its places and three first tasks. Start with TRIP-1, "Train times for one route"?

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-new-project-dark.webp">
  <img src="images/skill-new-project-light.webp" alt="The new project's Project tab: brief, rules, a milestone and two places">
</picture>

### pivot-shelve-project

Pause, abandon, retire or ship. It asks for the reason, because the reason is what lets you come back.

> **You:** pause the photo book
>
> **Agent:** Until when, or until what?
>
> **You:** february, we're waiting for the holiday photos
>
> **Agent:** Paused until February 1. BOOK-2 is back in Ready, with a note on where the captions stopped. Is the cover photo still for you to pick when it comes back?
>
> **You:** yes

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-shelve-project-dark.webp">
  <img src="images/skill-shelve-project-light.webp" alt="The Shelf with Family photo book, paused, with the reason and its wake date">
</picture>

### pivot-revive-project

Catches you up on a project you left, then brings it back.

> **You:** pick the chess engine back up
>
> **Agent:** A small chess engine that learns from its own games. You paused it until Tidepool 2.0 ships. The self-play generator is done, and training the first net is open.
>
> Revive it to Exploring or Building, pause it again, or leave it?
>
> **You:** building
>
> **Agent:** What's the first thing you want working?
>
> **You:** a way to tell if a net beats the last one
>
> **Agent:** Chess engine is in Building, with CHESS-3, "Measure a net against the last one over 200 games", on top.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skill-revive-dark.webp">
  <img src="images/skill-revive-light.webp" alt="Chess engine in Building, with the new task on top">
</picture>
