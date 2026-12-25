---
name: stephen-capture
description: Capture a task, bug or idea into Stephen from one sentence, filing it in the right project and track with Done-when checks. Use when the human says "add a task", "log a bug", "remember to", "idea:", or mentions work that should not be lost.
---

# Stephen capture

Fast in, low friction. Ask at most one question.

## 1. Classify

- **Bug**: something broken ("crashes", "wrong", "doesn't work").
- **Task**: work on an existing project.
- **Spark**: a new idea that isn't part of any project yet.

## 2. Place it

- In a repo that checked in, the project is the checked-in one unless the human names another.
- Otherwise match the words against `projects` (names and keys). If two fit or none does, ask: "Which project:
  A, B, or a new idea?" This is the one question.
- Track and milestone: use one only if the human named it or it obviously matches an existing one in the brief.

## 3. Write it

Call `capture`:

- `text`: a short imperative title ("Fix Safari export button"), not the human's whole sentence.
- `kind`: `task`, `bug` or `spark`.
- `description`: the rest of what they said, plus repro steps for bugs.
- `doneWhen`: 1 to 3 checks that can be shown with evidence ("Export works in Safari 18, screenshot attached").
  Propose them from what was said; don't invent scope.
- `priority`: only if they said how urgent it is ("urgent" is `highest`). Left out, it is `medium`.
- `links`: PRs, commits or pages they pointed at.
- `blockedBy`: keys of tasks that must finish first, if they said so ("after PIVO-12").
- If it has to wait for a CI build ("once the release build is out"), call `wait_for_build` on the new task with the workflow's
  file and the branch, tag or commit.
- `later: true` if they said "someday", "eventually" or "not now".

## 4. Confirm

Reply with one line: the key as a link (`url` in the reply), the title, where it landed. Offer to change it only if you guessed the project.
