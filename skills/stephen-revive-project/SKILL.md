---
name: stephen-revive-project
description: Catch the human up on a paused, abandoned or retired Stephen project and, if they want, bring it back to active work. Use when the human says "revive X", "pick X back up", "where was I with X", or when a paused project's wake date arrives.
---

# Stephen: revive a project

## 1. Catch up

1. Resolve the project from `projects`.
2. `checkin` with `project` set and `ephemeral: true`: brief, rules, stage note, places, tracks, milestones.
3. `search` with the project and `status: ["ready", "later", "needs_you", "verify"]` for open work.
4. `changes` with the project and a `since` a week or two before it was shelved, to find where it stopped. If the history
   doesn't go back that far, `get` the most recently dropped or logged tasks.
5. `where` with this device's name, to say if the work is reachable from here.

## 2. Brief the human

Six lines at most:

- What it is (one line from the brief).
- Why it stopped (the stage note).
- Where it stopped (the last work-log `next`).
- What is still open (counts by status, and the top three).
- Where the work lives, and whether this device has a local copy.
- What changed since (if the brief or the human mentioned dependencies, check versions and say so in one line).

## 3. Ask

"Revive it to Exploring or Building, re-pause it, or leave it?"

- Revive: ask "What's the first thing you want working?" Capture it if new, put it at the top with `update`
  `before`, and call `project_stage` with the stage they picked and a `note` ("revived: <goal>").
- Re-pause: ask for a new wake date; `project_stage` `paused` with `wakeOn`.
- Leave: nothing.

Offer to run the stephen-plan-day skill with the first task on Must.
