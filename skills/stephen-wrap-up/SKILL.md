---
name: stephen-wrap-up
description: End a working session in Stephen, logging work, linking PRs, recording artifacts and needs-you steps, and proposing tomorrow's plan. Use when the human says "wrap up", "that's it for today", "end session" or is about to leave.
---

# Stephen wrap-up

Leave Stephen so that the next session, yours or another agent's, can pick up cold.

## 1. Account for every task you touched

For each task you started, changed or discussed this session:

1. `log` with `did` (what changed), `found` (surprises, dead ends), `next` (the very next step: the next check-in opens with it).
2. `link` each PR, commit, branch and deploy that isn't linked yet.
3. `artifact` for builds, docs, videos or sites made this session, with `status` and `expiresAt` for CI artifacts.
4. Status:
   - Work done and checks met: use the stephen-verify-task skill.
   - Waiting on the human: `needs_you` with the step, `where`, and `choices` if it is a decision.
   - Unfinished: leave it in Doing if you will be back tomorrow; otherwise `update` `status: "ready"`.

Do these without asking; they only record what happened.

## 2. Ask two questions

1. **"Anything I missed?"** Show a one-line list of what you are about to record. Fix it if they correct you.
2. **"Tomorrow:"** propose up to 3 Must and 3 Stretch items (unfinished work first, then `whats_next`). Ask them to
   confirm or edit.

## 3. Close

Call `wrap_up` with:

- `summary`: two lines: what moved, and what is next.
- `costUsd`: the session cost if you know it; otherwise leave it out.
- `planTomorrow`: the items the human confirmed (leave out if they didn't confirm).

Then tell the human in one line what is waiting on them, if anything.
