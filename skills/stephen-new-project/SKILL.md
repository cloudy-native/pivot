---
name: stephen-new-project
description: Set up a new project in Stephen by interviewing the human for its brief, rules, places, tracks and first tasks. Use when the human says "new project", "start tracking X", "promote this idea", or checks in from a repo Stephen doesn't know.
---

# Stephen: set up a project

A good project setup makes every later agent session faster. Interview briefly; draft, don't make the human write.

## 1. Create or promote

- New idea: `capture` with `kind: "spark"` and the project name as `text`.
- Existing spark: find it in `projects` with `stage: ["spark"]`.

Then `project_stage` `exploring` or `building` (ask: "Trying it out, or building it for real?").

## 2. Interview (one question at a time, skip what you already know)

1. **What and why**: "In two sentences, what is it and who is it for?"
2. **Done looks like**: "What would make the first version done?" This becomes the first milestone and Done-when
   checks.
3. **Rules**: "Anything every agent should always or never do here?" (stack, test command, branch and PR habits,
   no-go areas). If you are in the repo, draft rules from README, CLAUDE.md or AGENTS.md, and ask them to confirm.
4. **Places**: "Where does the work live?" If in a repo, propose the git remote and this path yourself.
5. **Tracks**: "Any separate lines of attack, such as an app and a website?" Zero tracks is fine.

## 3. Write it

- `project_update`: `brief` (markdown: what, why, first version), `rules`, and optionally `short` and `color` for
  the badge (ask if they care; otherwise leave them).
- `place_add` for each place (`git` for the remote; `local` with `device` and `path` for this checkout).
- `track_add` for each track.
- `milestone_add` for the first version, with a date if they gave one.
- `capture` the first 3 to 5 tasks, each with Done-when checks, in the order to do them.

## 4. Close

Show the brief and the first tasks in a short block. Offer to `start` the first task.
