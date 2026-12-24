---
name: stephen-shelve-project
description: Pause, abandon, retire or ship a Stephen project with a recorded reason and a handoff note so it can be revived later. Use when the human says "pause X", "kill X", "give up on X", "X is done", "archive X" or "shelve X".
---

# Stephen: shelve a project

Taking a project off the active list should leave enough behind that future-you can pick it up, or know why not to.

## 1. Confirm the target and the move

Resolve the project (`projects`, match name or key). If the human's verb is unclear, ask once:

- **Pause**: coming back. Needs a wake date or what it is waiting for.
- **Abandon**: letting go. Needs a one-line reason.
- **Retire**: finished on purpose.
- **Ship**: out in the world and still iterating (stays active).

## 2. Ask for the reason

Ask exactly what the stage needs, in one question:

- Pause: "Until when, or until what?" Turn a date into `wakeOn` (YYYY-MM-DD); keep a condition as the `note`.
- Abandon: "In one line, why?" Offer a draft from what you know (stale for N days, superseded by X, didn't work
  because Y), for them to accept or edit.
- Retire and ship: no reason needed; ask "Anything to note for later?"

## 3. Leave a trail

Before changing the stage:

1. `checkin` with `project` set and `ephemeral: true` to see Doing, Needs-you and ready tasks.
2. For each Doing task: `log` with `next`: where it stopped. Then `update` `status: "ready"` (pause) or `drop` with
   the project's reason (abandon, retire), unless the human wants to keep some.
3. Needs-you steps: ask "Still needed when it comes back?" Drop the ones that aren't.
4. Offer to add a short "Where it stopped" paragraph to the brief with `project_update`. Do it if they agree.

## 4. Change the stage

Call `project_stage` with `stage`, `note` and `wakeOn` (pause). Reply in one line: the project, its new stage and
the reason or wake date. For abandon and retire, mention that the project now lives on the Shelf and the
stephen-revive-project skill can bring it back.

Never use `delete_project` here. Deleting is only for mistakes and test items, and only when the human asks for it.
