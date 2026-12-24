---
name: stephen-plan-day
description: Plan the human's day in Stephen, proposing Must and Stretch items from carry-overs, needs-you steps and ready work, then saving the plan they agree to. Use when the human says "plan my day", "what should I do today", or after a standup with no plan.
---

# Stephen: plan the day

A day plan is small on purpose: at most 3 Must and 3 Stretch.

## 1. Read

1. `plan_day` (no items): today's plan and each item's `carried` count.
2. `standup`: what needs the human, projects that are stale or waking, and `human`, how they like to work. Let their
   priorities and work style shape the proposal.
3. `whats_next` with `limit: 15`: ready work across active projects.

## 2. Ask one question first

"Anything fixed today: a deadline, a meeting, a project you want to push?" Use the answer to weight the proposal.
Skip the question if the human already said.

## 3. Propose

Order:

1. Needs-you steps that block an agent (they unblock the most work).
2. Carried items, unless carried 3+ days; for those ask "still Must, or drop it from today?"
3. Ready work, highest rank first, preferring projects in Building, then Shipped, then Exploring. Prefer tasks whose
   milestone is due soon (`whats_next` gives each one's `milestone` and `due`).

Show the plan as two short lists with keys. Say in one line why each Must is a Must.

## 4. Save

When the human agrees (or edits), call `plan_day` with the full `items` list in order, `slot` `must` or `stretch`.
The call replaces the plan, so include items that stay.

Reply with the saved Must list only.
