---
name: stephen-verify-task
description: Verify a Stephen task against its Done-when checks, collect real evidence for each (tests, PRs, screenshots, deploys), and move it to Done, or hand verification to the human. Use when work on a task is finished, or the human says "verify", "close", "mark done" or "is X done?".
---

# Stephen: verify a task and move it to Done

Done means every Done-when check has evidence someone else could follow.

## 1. Read the checks

`get` the task. List its Done-when checks with any evidence already recorded.

If it has **no checks**, propose 1 to 3 from its title and description and ask: "Done against these?" Save the
agreed checks with `update` `doneWhen`.

## 2. Gather evidence, check by check

For each check without evidence, find something concrete, in this order of preference:

1. A test run you just did: the command and the pass line (or the CI run URL).
2. A merged PR or commit (`link` it to the task if it isn't).
3. A deploy or live URL that shows it, after you fetched or opened it.
4. An artifact (`artifact`): screenshot, build, doc.
5. A note from the human, quoted.

Do the work to get it: run the tests, open the page. Never write evidence you didn't see. If a check fails, stop and
tell the human which one and why; `log` it in `found`, and leave the task in Doing.

## 3. When only the human can confirm

If a check needs the human (try it on their phone, look at the design, sign in to a console), call `needs_you` with
the step and `where`, and record the evidence you do have with `verify` (without `close`). Tell them what to check.

## 4. Move it to Done

- All checks have evidence: `verify` with the `evidence` list and `close: true`.
- The human wants it Done anyway: `done` with a `resolution` saying why checks are unmet. Ask first; pass on any
  warning Stephen returns.
- It turned out not to be needed: `drop` with the reason, or `supersededBy` the replacing task.

Reply with the key, the outcome, and one line of evidence per check.
