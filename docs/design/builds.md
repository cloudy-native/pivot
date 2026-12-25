# Builds a task waits for

A task can wait for a GitHub Actions workflow, such as "upload the build" for `release.yml` on `v1.4.0`. Until a run passes, the task
is blocked: it is marked in the list, and `whats_next` leaves it out. It stands on the [GitHub connection](github.md) and keeps
its rules: read-only, no timer, and webhooks that never touch Aurora.

The code is in `builds.rs` of each layer: `services/github` finds the run that decides, `services/api` takes what was asked for,
`services/db/src/pivot` moves the task (`settle`), and the table is in `0026_builds.sql`.

## What a build is

A repository, a workflow's file, and what it runs on: **a commit**, **a branch or tag**, or **one exact run** by its address, which needs
no file. A task can wait for up to 20. Without a repository, it is the one GitHub repository among the project's
places. If there are several, the panel asks which. A repository that is there under its old name too counts once (`place_repo` in
`0029_place_repo.sql`): each read keeps the new names it was redirected to in `github_connections.renamed`.

```mermaid
stateDiagram-v2
  [*] --> Waiting: you or an agent add the build
  Waiting --> Running: GitHub starts a run
  Running --> Passed: run succeeds
  Running --> Failed: run fails, is cancelled or times out
  Failed --> Running: re-run, or a newer run
  Passed --> [*]
  note right of Waiting
    Task is blocked
  end note
  note right of Running
    Task is blocked. If it was in
    Needs you, it goes back
  end note
  note right of Failed
    Task goes to Needs you,
    with the failing job
  end note
  note right of Passed
    Task is unblocked.
    Build outputs are linked
  end note
```

Stephen looks when it has a reason to, so it can miss a state between two looks: Waiting can go straight to Passed. A build that can't be
read (`unseen`: no such file, a repository the app wasn't given, no permission, or GitHub disconnected) blocks the task too, and the next look tries again.

- **The newest run decides.** On a branch or tag, it has to have ended after the build was added, or still be going. Otherwise a task
  waiting for the next release from `main` would be free at once, because of the last one. A commit or an exact run has no
  such limit.
- **Skipped runs and runs from forks don't count.** Anyone can push a branch of the same name to a fork.
- **Passed is the end.** What runs later on the branch changes nothing. Adding the same branch or tag again waits for its next run.

## What it does to the task

- **A failure moves a task in Ready or Doing to Needs you**, with the workflow, the job that failed and the run's address. Later,
  Verify, Done and Dropped tasks stay where they are. A task in Needs you for something else keeps its step, and gets this one when it
  is back in Ready or Doing.
- **Once for each attempt.** `told` holds the run and the attempt. A task you send back to Ready stays there until the
  workflow fails again.
- **The next attempt takes it back** to the status it had (`back`), unless its step was changed since (`step`). Removing the build does too.
- **What a run that passed made** becomes artifacts of the task, of kind `build`: name, address and expiry date, ten at most. The files
  stay on GitHub, which deletes them when they expire.
- **History** says who made the task wait, how the build ended and which moves GitHub caused. That a build runs isn't recorded.
- **A task that is deleted and brought back** still waits for its builds, and a renamed repository gives them its new name.

Moving to Needs you this way sends no [notification](live-updates.md). Stephen notices when it is open or an agent checks in, so someone is there.

## How the news arrives

```mermaid
sequenceDiagram
  participant H as You or an agent
  participant S as Stephen API
  participant D as DynamoDB
  participant P as Aurora
  participant G as GitHub
  participant T as Open tab
  H->>S: this task needs release.yml on v1.4
  S->>P: save the build, Waiting
  S->>D: note: a build is awaited in me/app
  S->>G: read the newest matching run, for the first answer
  G->>S: webhook: workflow_run in progress or completed
  S->>D: is a build awaited in me/app?
  Note over S,D: No: stop here. Aurora stays asleep
  S->>D: mark: there is news
  S-->>T: GitHub has news
  Note over T: No tab open? The mark waits for the next<br/>tab or agent check-in
  T->>S: refresh
  S->>P: which builds are awaited?
  S->>G: read the newest matching run
  alt succeeded
    S->>G: read its artifacts (names and links)
    S->>P: Passed, unblock the task, link artifacts
  else failed
    S->>G: read its jobs
    S->>P: Failed, move the task to Needs you with the job's name
  else still going
    S->>P: Running
  end
  S-->>T: something changed
```

- **Most repositories run many workflows**, on every push. So a `workflow_run` webhook is news only if a task waits for a build in that
  repository. The list of those is in DynamoDB (`g#builds`), and each read of GitHub writes it again.
- **A read asks about 30 builds at most**, the longest waiting first, and only those that haven't passed, on open tasks of live projects.
- **Names from outside stay out.** A workflow can name its jobs and artifacts after what set it off, such as the title of an issue
  anyone can open, and agents read tasks. So those names are kept only for runs set off by something that takes write access (`OURS`): a push, a
  pull request from the repository itself, a schedule, a release or someone starting it by hand. For others the task says that the workflow failed, without the job.

Rejected: copying the files (they can be large, and GitHub has them), waiting for any workflow on a commit (the checks on a pull request
say that), and a timer that asks GitHub.
