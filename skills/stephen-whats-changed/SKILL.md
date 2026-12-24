---
name: stephen-whats-changed
description: Tell the human what changed in a Stephen project, or everywhere, since a day or time, and who did it. Use when they ask "what changed since Monday", "what happened while I was away", "who changed this" or "show me the history of PIVO-12".
---

# Stephen: what changed

Stephen records every change with who made it: the human in the app, or which agent. The `changes` tool reads that record.
This skill only reads. Change nothing.

Needs the Stephen MCP server (`stephen`). If its tools are missing, say so and stop.

## 1. Ask Stephen

Call `changes` with:

- `project`: the project they named. "This project" is the one you checked in to; in a repo you haven't checked in from,
  find it with `projects`. Leave it out for "everything".
- `since`: their own words, such as `monday`, `yesterday`, `3d` or `2026-12-21`. Stephen reads them in the human's time zone,
  and a weekday is the last one before today. If they gave no time, leave it out for the last 7 days.
  "Since I last looked" is `last looked`.
- `until`: only if they gave an end ("last week" is `since` its Monday, `until` its Sunday).
- `by`: `human` for "what did I do or decide?", `agents`, or one agent's name.
- `kind`: for one kind of change, such as `deletes`, `builds` (what shipped), `rules`, `waiting` or `stopped`.

For one task ("who changed this?"), pass `task` instead. That returns every entry, newest first, with before and after.
A deleted task's key works too.

## 2. Tell it

The reply has the net effect on each task (`tasks`), and what each session did (`sessions`), not every step. What a session
wrote in the log, linked or built is listed under that session only. Lead with the outcome:

1. One line: how many tasks were finished, added and dropped, and in how many projects.
2. **Finished**, then **Started or moved**, then **New**. Key, title and the one detail that matters, usually from its `log`.
3. **Decisions**: changes to stage, brief, rules, milestones or tracks (`other`, also inside `sessions`).
4. **Waiting on you**: `waits` without an `until`, longest first, with how long each has waited. Then tasks in `verify`.
5. **Stopped midway**: sessions whose `state` is `stopped`, with the last thing they logged.

If they asked session by session ("what did each session do?"), go through `sessions` instead: the summary, or for one
without a summary its tasks and last log entry.

Say who did it where it isn't obvious (`by`). Skip empty groups, priority shuffles and small edits unless they ask.

Pass on what the reply says about its limits: `note` (history starts later than they asked), `truncated` and `notShown`. If there is a `next`,
older sessions were left out: call again with it as `before` if they want those.
Don't fill a gap with a guess.

## 3. If they want more

- The full story of one task: `changes` with `task`.
- A file to keep or share: the app exports history and tasks (**Project** tab, or **Settings → Export**). Agents can't.
