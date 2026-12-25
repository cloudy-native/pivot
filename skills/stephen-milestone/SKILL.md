---
name: stephen-milestone
description: Plan, check or close a milestone of a Stephen project, such as a version, a launch or a deadline. Use when the human says "plan 2.0", "what's left for the launch", "are we on track", "will we make the date", "close the milestone" or "we shipped 2.0".
---

# Stephen: head for a milestone

A milestone says what a project is heading for and what done looks like. It has a date only if there is a real one.

## 1. Read

1. `checkin` with `project` set and `ephemeral: true`: `milestones` (soonest first, with `dueIn` days and `progress`), rules
   and tracks. If the human didn't say which project, use the repo you are in, or ask once.
2. `search` with the project, the `milestone` and `status: ["later", "ready", "doing", "needs_you", "verify"]`, `limit: 50`:
   what is still open in it. `total` says if there are more.

Then do the part they asked for: plan, check or close.

## 2. Plan

1. **Done looks like**: "What has to be true for it to be done?" Draft one sentence somebody could check, for them to
   accept or edit. Skip it if the milestone has one that still holds.
2. **Date**: "Is there a real date?" Never suggest one yourself, and never leave a guess in it.
3. **What's in**: `search` the project's other open tasks. Propose two short lists with keys: in, and not needed for this.
   Then name what is missing: things the sentence promises that no task covers.
4. When they agree: `milestone_add` (or `milestone_update`), `update` each task with its `milestone`, and `capture` the
   missing ones with Done-when checks. Leave the rest where they are, unless the human wants them in Later.

If a reply has `newMilestone`, the name was mistyped and made a new one: put the task in the right one, set the mistyped
one to dropped, and say so.

## 3. Check

Say in four lines at most:

- Days left, and done out of total.
- What waits for the human in it, with the step and where. This is often what decides the date.
- What is in Doing, and what is blocked.
- Your honest view of whether it holds, and why. Stephen has no estimates, so don't give a percentage or a forecast date.

If it doesn't hold, offer three moves: take tasks out (name which), move the date, or push on. Make the change they pick.

## 4. Close

If the milestone has a `release`, it is out on GitHub and filed already: only the open tasks are left to place.

1. Read what done looks like back to them: "Is this true now?" If you can check a part of it yourself, do, and say what you saw.
2. For the tasks still open, propose where each goes: the next milestone, or Later. Numbered, so they can answer "1 next,
   2 later". Drop one only with their reason.
3. `update` those tasks (`milestone`, or `status: "later"` with `milestone: ""`), then `milestone_update` with
   `state: "done"`, or `"dropped"` if they gave up on it. Its reply lists `openTasks`: there should be none.
4. Record what came out of it with `artifact` and its `milestone`, if the reply's `artifacts` lack a build, release or
   page you know of.

Reply in one line: the milestone, when it was due, how many tasks were done and where the others went. If another is open,
name it as what comes next.
