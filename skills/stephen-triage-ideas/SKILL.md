---
name: stephen-triage-ideas
description: Go through Stephen's ideas inbox (Spark projects) with the human and decide for each one, explore, fold into a project, or let go. Use when the human says "triage ideas", "clean up the inbox", or the standup shows many sparks.
---

# Stephen: triage ideas

## 1. Load

Call `projects` with `stage: ["spark"]`, oldest first. Also call `projects` with
`stage: ["exploring", "building", "shipped"]` so you can suggest where an idea could fold in.

If there are none, say so in one line and stop.

## 2. One idea at a time

For each spark, show: name, age, its brief in one line, and your suggestion with a reason. Then ask:

**"Explore it, fold it into <project>, keep it as an idea, or let it go?"**

Suggest:

- **Fold in** when it plainly extends an active project.
- **Let go** when it is old (60+ days), vague, or duplicated by something already built.
- **Explore** only when the human has been circling it (several related sparks, or they mention it often).
- **Keep** otherwise.

Batch: if there are more than 8, offer to go through them in groups of 5, and accept answers like "1 go, 2 keep,
3 fold into Stephen".

## 3. Apply

| Answer | Call |
| --- | --- |
| Explore | `project_stage` `exploring`, then offer to write a brief with `project_update` |
| Fold into X | `merge_projects` `from` the spark `into` X |
| Let go | `project_stage` `abandoned` with `note`: the human's one-line reason (ask for one if they gave none) |
| Keep | nothing |

## 4. Close

One line: how many explored, folded, let go and kept.
