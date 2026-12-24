---
name: stephen-needs-you
description: Walk the human through Stephen's needs-you queue grouped by where each step happens, and record what they did so agents can continue. Use when the human says "what do you need from me", "clear my queue", or is at a device or account where steps are waiting.
---

# Stephen: clear the needs-you queue

Steps only the human can do pile up by place: a laptop, a phone, an App Store console, a decision. Clear them a place
at a time.

## 1. Load and group

Call `standup` and take `needsYou`. Group by `where`. If the human said where they are ("I'm on the Windows laptop"),
put that group first and offer only that group. Within a group, start with what has waited longest (`since`).

## 2. Walk the group

For each step, show the task key, the step, its `choices` if it has any, and anything that helps them do it fast: the link, the command, the
path from `where` for this device. Then ask: **"Done, skip for now, or no longer needed?"**

Accept batch answers ("1 and 3 done, 2 skip").

## 3. Record

| Answer | Call |
| --- | --- |
| Done | `answer` with what the human said (and any value they gave you, such as a version number, but never a secret); the task is Ready for an agent to pick up. If that step was the last check, `verify` it as well |
| Done, and it was a decision | `answer` with the decision, so the next agent follows it; add it to project rules with `project_update` if it applies beyond this task (ask first) |
| Skip | nothing |
| No longer needed | `log` why, then `update` `status: "ready"` or `drop` if the whole task is moot (ask which) |

## 4. Close

One line: steps cleared, steps left, and the place they are waiting at.
