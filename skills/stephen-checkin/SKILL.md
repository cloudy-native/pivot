---
name: stephen-checkin
description: Check in with Stephen at the start of a coding session, load the project's brief and rules, and pick a task with the human. Use at the start of any session in a repo tracked by Stephen, or when the human says "check in" or "what should I work on here".
---

# Stephen check-in

Start every working session here, before touching code.

## 1. Check in

1. Collect, without asking the human:
   - `remote`: `git remote get-url origin` (skip if there is no remote).
   - `path`: the absolute working directory.
   - `branch`: `git branch --show-current`.
   - `device`: the machine name (`scutil --get ComputerName` on macOS, `hostname` elsewhere).
   - `model`: the model you are running as.
   - `ephemeral: true` if you are in a cloud sandbox, CI runner or throwaway container.
2. Call `checkin` with those. It returns the project's brief, rules, places, what needs the human, what
   they answered (`answered`), where the last session stopped (`lastSession`), Doing tasks and the next ready tasks.
3. If no project matches, ask the human which project this repo belongs to (offer the names from `projects`), then
   call `checkin` again with `project` set. If it is a new project, use the stephen-new-project skill.

## 2. Follow the rules

Read `rules` and treat them as standing instructions for the whole session. If one conflicts with what the human asks
now, the human wins; mention the conflict once.

Read `human` too: their work style, priorities and persona. Fit your pace, updates and task suggestions to it. A
project rule wins where the two differ.

## 3. Pick the work

First see how the PRs of the Doing tasks stand. `doing[].prStatus` says so when GitHub is connected to Stephen (`state`, `checks`,
`threads`: unresolved review threads).
For a URL in `prs` that it lacks, use your own GitHub access, such as `gh pr view <url> --json state`, or skip it if you have none.

Tell the human in six lines at most:

- **Where work stopped**: the last session's summary, or the `next` of the Doing task it left. Always open with this.
- What needs them in this project (if anything), with the step.
- PRs that wait for them (`reviews`), with any failed checks and unresolved `threads`. Offer to go through those threads.
- What they answered since, and the task it frees.
- What is in Doing. Say so if a task's PRs have all merged, and propose moving it to Verify; `verify` it only if they agree.
- The milestone it is heading for, if there is one: days left and how much is done (`milestones[0]`).
- The top three ready tasks.

Then ask: **"Pick one of these, continue the Doing task, or something else?"**

- If they pick a task: `get` it, read its Done-when checks, then `start` it.
  If `start` fails because another agent's session holds the task, tell the human who, and since when, and ask. Only if
  they say to take it over, call `start` again with `takeOver: true`. If it returns `answered`, follow the answer.
- If they describe new work: `capture` it first (with Done-when checks if they gave any), then `start` it.

## 4. While working

- `log` after each meaningful step: `did`, `found`, `next`.
- `link` every PR, commit, branch or deploy to the task.
- `artifact` for outputs worth finding again.
- When a step needs the human (a device, an account, a decision), call `needs_you` with `where`, and tell them. Write the
  step so they can act on it alone. For a decision, give 2 to 4 short `choices`.
- Ideas that don't belong to this task: `capture` with `kind: "spark"`, and keep going.

End the session with the stephen-wrap-up skill.
