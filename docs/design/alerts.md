# Security alerts

Alerts that GitHub raises become tasks: Dependabot's about packages, code scanning's about the code, and secret scanning's about
keys that were committed. They stand on the [GitHub connection](github.md) and keep its rules: read-only, no timer, and webhooks
that never touch Aurora.

The code is in `alerts.rs` of each layer: `services/github` reads them, `services/api` puts them into words, `services/db/src/pivot`
makes and finishes the tasks (`alerted`), and the table is in `0028_alerts.sql`.

```mermaid
stateDiagram-v2
  [*] --> Ready: critical or high
  [*] --> Later: medium or low
  Later --> Ready: a worse alert about the same thing
  Ready --> Done: every alert has ended, at least one fixed
  Later --> Done: every alert has ended, at least one fixed
  Ready --> Dropped: all dismissed on GitHub
  Later --> Dropped: all dismissed on GitHub
  Done --> [*]
  Dropped --> [*]
```

A task in Doing, Needs you or Verify ends the same way.

- **One task for each thing to do**: a package in a repository, a code scanning rule, or one secret. Its alerts are links on it, 20
  from one read at most. A new alert joins the open task about the same thing, and raises its priority if it is worse.
- **Priority** follows GitHub's level: critical is highest, then high, medium and low. A secret counts as critical. A code scanning
  finding without a security level, such as unused code, makes no task.
- **The project** is the one with the repository among its places. If several have it, it is the one used last.
- **Done needs evidence.** The task has one Done-when check, and the address of a fixed alert is the evidence for it. If you added
  checks that have none yet, the task goes to Verify instead.
- **Your word stands.** An alert makes a task once. If you drop or delete the task, or mark it Done, the alert doesn't bring it back,
  unless it was over on GitHub and is opened there again. A new alert about the same package does make a new task.
- **At most 20 new tasks from one read**, the worst first. The rest come with later reads.

## What is read, and when

Alerts are read once a day, if GitHub is read at all, and when a webhook says that one came or went or that the app was given other
repositories. That mark is `g#alerts` in the live-updates table. Webhooks about other branches and pull requests are dropped, since
code scanning speaks up for each of them.

A read asks for the newest 100 open alerts of each kind in each repository. If one that is known isn't among them, that proves nothing, so it asks
for the 100 that ended last and looks there. If GitHub fails here, the rest of the read is saved, and alerts are asked for again. A
repository where a kind is turned off, or that the app wasn't given, has none.

## What isn't taken

- **No words.** An advisory's text, a rule's description and a finding's message were written by other people, and agents read tasks.
  Stephen takes names, numbers and levels, and drops every character from them that a package, rule or version doesn't need.
- **No secrets.** GitHub sends the secret along unless asked not to (`hide_secret`). Stephen always asks, and a test fails if it doesn't. The field
  isn't read either.

`github_alerts` keeps each alert's address, state and task. It is a copy, so it leaves no history of its own; what happens to tasks does. It
has no foreign key to the task, so that an alert whose task was deleted is still known.
