---
name: stephen-standup
description: Run the human's daily standup in Stephen, asking them about stale work, blockers and what's next before changing anything. Use when they say "standup", "morning check", "what's going on" or start their day.
---

# Stephen standup

A short, interactive standup across all of the human's projects. You gather the facts from Stephen, then **ask** the
human about everything that needs a judgment call. Change nothing until they answer.

Needs the Stephen MCP server (`stephen`). If its tools are missing, say so and stop.

## 1. Gather (no questions yet)

1. Call `standup` (pass `day` only if the human named one). It returns:
   - `human`: their work style and priorities. Fit the report and your recommendations to them.
   - `needsYou`: steps waiting on the human, with the `step`, any `choices`, `where` they happen and
     `since` when they have waited.
   - `reviews`: open PRs that wait for the human, with their `checks`, unresolved review `threads` and `tasks` (only with GitHub connected to Stephen).
   - `verify`: tasks waiting for evidence or a look.
   - `doing`: tasks in progress, with `quietDays`, the latest `next` and linked `prs`. Quiet for 3 days or more is **stalled**.
   - `projects`: active projects with `idle` days, their `idleDays` window, `open` count and `stale` flag.
   - `milestones`: open milestones of active projects, soonest first, with `dueIn` days and `progress`.
   - `waking`: paused projects whose wake date has come.
   - `recommendations`: one per milestone that is late, due within a week or finished but open, and one per stale
     or waking project (`recommend` and `why`).
2. Call `plan_day` with no items to read today's plan and its carry-over counts (`carried`).
3. See how the PRs of the Doing tasks stand: `prStatus` says so when GitHub is connected to Stephen. For a URL in `prs` that it
   lacks, use your own GitHub access, such as `gh pr view <url> --json state`, or skip it if you have none. If all of a task's
   PRs have merged, it may be **ready to verify**.
4. Call `changes` with `since: "yesterday"` for what was finished since the last standup, and
   which sessions stopped without wrapping up (`state: "stopped"`).

## 2. Report, then ask

Write one compact report, grouped like this, skipping empty groups:

- **Since yesterday**: what was finished, in a line or two.
- **Needs you** (grouped by `where`): the step and the task key. One line each.
- **PRs that wait for you**: the link, its task, whether checks failed, and how many review threads are unresolved.
- **Waiting to verify**: key and title.
- **Today**: Must, then Stretch. Mark carried items with how many days they have carried.
- **Merged, still in Doing**: key, title and the PR.
- **Stalled in Doing**: key, title, quiet days and the `next` it stopped at.
- **Milestones**: those in the recommendations: name, project, days left or late, and what is still open.
- **Idle projects**: name, idle days against its window, and Stephen's recommendation with its reason.
- **Waking**: paused projects whose wake date came.

Then ask the clarifying questions, **one group at a time**, in this order. Number the items so the human can answer
"1 keep, 2 pause till March, 3 drop".

1. **Blockers**: for each Needs-you item: "Done, still blocked, or no longer needed?" For a decision, offer its
   `choices`.
2. **Merged tasks**: "Move to Verify?"
3. **Stalled tasks**: "Still on it, back to Ready, park in Later, or drop?" Ask what is in the way if it is
   still on.
4. **Carried items** (carried 2+ days): "Keep it on Must, move to Stretch, or take it off today?"
5. **Milestones**: finished ones: "Close it?" (`milestone_update` with `state: "done"`). If tasks are still
   open, ask where they go (the next milestone, or Later) and move them with `update` first. Late or due soon: "Cut scope, move the
   date, or push on?" Suggest which open tasks could go to the next milestone (`update`) before suggesting a new date.
6. **Idle and waking projects**: offer the recommendation and the alternatives: keep going, pause (ask for a wake
   date or what it waits for), abandon (ask for a one-line reason), retire or ship.
7. **What's next**: "Anything new since yesterday that should go on today?" If the plan is thin, call `whats_next`
   and offer the top three ready tasks.

Keep each question to a line. Accept short answers. If an answer is ambiguous, ask once more; do not guess.

## 3. Apply what they decided

Only after the human answers, and only what they said:

| Answer | Call |
| --- | --- |
| Blocker done, or decided | `answer` with what the human said; the task is Ready again |
| Merged, move to Verify | `verify`, with the PR as evidence for the checks it meets |
| No longer needed | `drop` with their reason |
| Stalled, back to Ready / Later | `update` with `status` `ready` or `later`, and `log` the reason in `found` |
| Keep / pause / abandon / retire a project | `project_stage` with `note` (and `wakeOn` for paused) |
| Today's plan changes | `plan_day` with the full new `items` list, Must first |
| New work | `capture` (see the stephen-capture skill) |

Never change a project's stage, drop a task or rewrite the plan without an explicit answer. Silence is "leave it".

## 4. Close

Finish with three lines at most: what changed, today's Must list, and the one thing that needs the human first.
