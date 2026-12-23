---
name: pivot-whats-changed
description: Tell the human what changed in a Pivot project, or everywhere, since a day or time, and who did it. Use when they ask "what changed since Monday", "what happened while I was away", "who changed this" or "show me the history of PIVO-12".
---

# Pivot: what changed

Pivot records every change with who made it: the human in the app, or which agent. The `changes` tool reads that record.
This skill only reads. Change nothing.

Needs the Pivot MCP server (`pivot`). If its tools are missing, say so and stop.

## 1. Ask Pivot

Call `changes` with:

- `project`: the project they named. "This project" is the one you checked in to; in a repo you haven't checked in from,
  find it with `projects`. Leave it out for "everything".
- `since`: their own words, such as `monday`, `yesterday`, `3d` or `2026-12-21`. Pivot reads them in the human's time zone,
  and a weekday is the last one before today. If they gave no time, leave it out for the last 7 days.
- `until`: only if they gave an end ("last week" is `since` its Monday, `until` its Sunday).

For one task ("who changed this?"), pass `task` instead. That returns every entry, newest first, with before and after.
A deleted task's key works too.

## 2. Tell it

The reply has the net effect on each task, not every step. Lead with the outcome:

1. One line: how many tasks were finished, added and dropped, and in how many projects.
2. **Finished**, then **Started or moved**, then **New**. Key, title and the one detail that matters, usually from its `log`.
3. **Decisions**: changes to stage, brief, rules, milestones or tracks (`other`).
4. **Waiting on you**: tasks whose status went to `needs_you` or `verify`.

Say who did it where it isn't obvious (`by`). Skip empty groups, priority shuffles and small edits unless they ask.

Pass on what the reply says about its limits: `note` (history starts later than they asked), `truncated` and `notShown`.
Don't fill a gap with a guess.

## 3. If they want more

- The full story of one task: `changes` with `task`.
- A file to keep or share: the app exports history and tasks (**Project** tab, or **Settings → Export**). Agents can't.
