# Personas and working styles

> Out of date (Dec 2026): written for the team tracker Pivot replaced. Epics, sprints, assignees, story points, AI intake and
> several keys below no longer exist. For the current app see [guide.md](guide.md).

Who uses LucidRelay, what they come to do, and the fewest keystrokes each job should take. This is the UX checklist: a change that adds a click to a flow below needs a reason.

Shared rules for every persona:

- Every edit applies instantly (optimistic) and can be undone with `⌘Z`.
- Everything reachable by mouse is reachable from `⌘K`.
- Work is one hierarchy: **epic → story → task or bug**. A story's parent is an epic; a task's or bug's parent is a story. Orphans are allowed (capture first, file later), wrong nesting is not.
- The AI proposes, a person approves. Every AI result cites its sources and shows a receipt (model, tokens, cost, and which of your preferences it used).

A persona can be picked in Settings (`g s`). It fills a starter work style, and the AI reads it alongside your priorities and work style.

## 1. Solo builder

Founder or lone developer running the whole project. Thinks in outcomes, hates ceremony, lives on the keyboard.

| Goal | Flow | Keys |
|---|---|---|
| Capture an idea mid-task | `c`, type, `⏎` (lands in backlog, parent optional) | 3 |
| Break an epic into stories | open epic, `n`, type, `⏎`, type, `⏎`… | 1 per story |
| Turn notes into tickets | `⌘K`, paste, pick "Turn into tickets", `⌘⏎` | 4 |
| Decide what to do next | `⌘K` "what should I work on?" | 2 |

Friction risks: forced fields on create; modal chains; having to pick a parent before writing the idea down.

## 2. Product owner

Owns the why and the order. Shapes epics into stories with acceptance criteria and keeps the backlog ranked.

| Goal | Flow | Keys |
|---|---|---|
| Write the stories for an epic | open epic, `n` repeatedly in the child list | 1 per story |
| Re-rank the backlog | drag rows, or `⌘K` "move SF-12 to Sprint 25" | 1 drag |
| See an epic's progress | open epic: children with status and points | 1 click |
| Move up from a task to its story and epic | `u`, `u` | 2 |

Friction risks: losing context when drilling down (no breadcrumb); stories created outside any epic; noisy boards full of tasks when they think in stories.

## 3. Engineering lead

Plans sprints, balances load, unblocks people. Reads the board by epic to see whether each outcome is moving.

| Goal | Flow | Keys |
|---|---|---|
| Stand-up | `2` (board, grouped by epic by default), collapse finished epics | 1 |
| Who is overloaded | `⌘K` "what is Sam working on?" | 2 |
| Rebalance work | `j/k` to a card, `a`, pick a person | 3 |
| Assign intake work sensibly | AI intake suggests assignees from each person's work style and says why | 0 |

Friction risks: a flat board that hides which epic is at risk; AI assignments with no reason given; grouping choice not remembered.

## 4. Engineer or QA

Picks up work, updates status, files bugs against the story they were testing.

| Goal | Flow | Keys |
|---|---|---|
| Find my work | `/` "my open issues in this sprint" | 2 |
| Move a card | `s`, `2` (In Progress) | 2 |
| File a bug against a story | open story, `n`, type `bug: …` or pick Bug, `⏎` | 2 + text |
| Split a story into tasks | open story, `n`, type, `⏎` per task | 1 per task |
| Jump from a bug to its story | `u` | 1 |

Friction risks: filing bugs with no parent (lost from the story's view); having to open a form to add a task; status changes needing the mouse.

## 5. Stakeholder (reads only)

Exec, sales or support. Wants to know if a promise will land, without learning the tool.

| Goal | Flow | Keys |
|---|---|---|
| Is the launch at risk? | `⌘K` "what's at risk?": cited answer | 2 |
| How far along is an epic | board grouped by epic: per-lane done/total | 0 |
| Where is a customer's bug | `⌘K` type the key or words | 2 |

Friction risks: jargon in answers; answers without sources; needing to know JQL-like syntax.

## 6. AI agent (API or MCP)

An automated client that files and updates work for a person (for example from Slack or a coding agent). Uses the same REST API as the SPA.

| Goal | Flow |
|---|---|
| File work in the right place | `POST /api/issues` with `parentId`; a wrong level fails with 400 and a plain message ("A task's parent must be a story") it can repair |
| Respect the team's way of working | read members' priorities, work style and persona from the snapshot before assigning |
| Stay reversible | every change is an ordinary issue edit a person can undo or revert |

Friction risks: silent acceptance of bad nesting; error messages only a human can parse; preferences locked in the UI with no API.

## Checklist for this release

| Feature | Personas served | Check |
|---|---|---|
| Hierarchy enforced on both backends, plain 400 errors | all, AI agent | wrong nesting rejected server-side and before the request in the SPA |
| Breadcrumb epic › story › task in the issue panel; `u` goes up | PO, engineer | one key per level |
| Child list with inline add; `n` focuses it | solo, PO, engineer | no modal to add a child |
| Board grouped by epic by default, toggle and collapse, remembered per user | lead, stakeholder | choice survives reload |
| Settings: priorities, work style, persona; `g s` and `⌘K` | all | AI results name the preference they used |
