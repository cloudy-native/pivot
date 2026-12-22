---
name: pivot-checkin
description: Check in with Pivot at the start of a coding session, load the project's brief and rules, and pick a task with the human. Use at the start of any session in a repo tracked by Pivot, or when the human says "check in" or "what should I work on here".
---

# Pivot check-in

Start every working session here, before touching code.

## 1. Check in

1. Collect, without asking the human:
   - `remote`: `git remote get-url origin` (skip if there is no remote).
   - `path`: the absolute working directory.
   - `branch`: `git branch --show-current`.
   - `device`: the machine name (`scutil --get ComputerName` on macOS, `hostname` elsewhere).
   - `model`: the model you are running as.
   - `ephemeral: true` if you are in a cloud sandbox, CI runner or throwaway container.
2. Call `checkin` with those. It returns the project's brief, rules, places, what needs the human, Doing tasks and
   the next ready tasks.
3. If no project matches, ask the human which project this repo belongs to (offer the names from `projects`), then
   call `checkin` again with `project` set. If it is a new project, use the pivot-new-project skill.

## 2. Follow the rules

Read `rules` and treat them as standing instructions for the whole session. If one conflicts with what the human asks
now, the human wins; mention the conflict once.

Read `human` too: their work style, priorities and persona. Fit your pace, updates and task suggestions to it. A
project rule wins where the two differ.

## 3. Pick the work

Tell the human in four lines at most:

- The project and its stage.
- What needs them in this project (if anything).
- What is already in Doing.
- The top three ready tasks.

Then ask: **"Pick one of these, continue the Doing task, or something else?"**

- If they pick a task: `get` it, read its Done-when checks, then `start` it.
- If they describe new work: `capture` it first (with Done-when checks if they gave any), then `start` it.

## 4. While working

- `log` after each meaningful step: `did`, `found`, `next`.
- `link` every PR, commit, branch or deploy to the task.
- `artifact` for outputs worth finding again.
- When a step needs the human (a device, an account, a decision), call `needs_you` with `where`, and tell them.
- Ideas that don't belong to this task: `capture` with `kind: "spark"`, and keep going.

End the session with the pivot-wrap-up skill.
