---
name: stephen-weekly-review
description: Run a weekly review across all Stephen projects, covering what shipped, what stalled, stage changes, milestones and next week's focus, asking the human for each decision. Use when the human says "weekly review", "how did the week go", or on Fridays or Mondays.
---

# Stephen weekly review

Wider and slower than the standup: once a week, look at every project and set next week's focus.

## 1. Gather

1. `projects` (all stages).
2. `standup`, for needs-you, verify, stale and waking.
3. For each project in Exploring, Building or Shipped: `checkin` with `project` set and `ephemeral: true` to read
   its brief, milestones, tracks and Doing.
4. `changes` with `since: "7d"` for what was finished, added, dropped and decided this week, and by whom, and what waited for
   the human and how long (`waits`).

## 2. Report

Per project, at most four lines:

- Stage, idle days against its window.
- Done this week (count, and the one that mattered most).
- Next milestone and whether it is on track (open tasks against days left).
- Doing and Needs-you counts.

Then a short cross-project section: Spark count, paused projects with wake dates, and total needs-you steps.

## 3. Ask

Go project by project, only where there is a decision:

1. **Milestone at risk**: "Move the date, cut scope, or push harder?" (`milestone_update` with a new date, or
   `update` tasks to another milestone or Later). One that was reached: ask where its
   open tasks go, move them with `update`, then `milestone_update` with `state: "done"`.
2. **Stage**: "Still Building, or ship / pause / abandon / retire?" Use the stephen-shelve-project skill for anything
   that leaves the active list.
3. **Brief and rules**: "Is the brief still true? Any rule agents should follow from now on?" Update with
   `project_update`.
4. **Tracks**: tracks with no open tasks: "done, or still a line of attack?"

Then ask: **"What are the 1 to 3 projects for next week?"**

## 4. Apply and close

Apply only what the human agreed. If they named focus projects, offer to run the stephen-plan-day skill for Monday.

Finish with: the focus projects, stage changes made, and anything still waiting on the human.
