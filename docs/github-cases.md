# GitHub, case by case

Seven things that happen between you, your agents, GitHub and Stephen, and who does what in each. They need
[GitHub connected](github.md).

| When | What Stephen does |
| --- | --- |
| [A pull request merges](#a-pull-request-merges) | Moves the task to Verify |
| [A pull request waits for you](#a-pull-request-waits-for-you) | Lists it in Needs you |
| [Someone comments on your pull request](#someone-comments-on-your-pull-request) | Lists it with how many comments are unresolved |
| [A task waits for a build](#a-task-waits-for-a-build) | Holds the task back until the build passes |
| [The build fails](#the-build-fails) | Moves the task to Needs you, with the job that failed |
| [A release closes a milestone](#a-release-closes-a-milestone) | Closes the milestone it is named after |
| [A security alert becomes a task](#a-security-alert-becomes-a-task) | Makes the task, and moves it to Done once it's fixed |

Read each drawing from the top. A box sits in the column of whoever acts, and the arrow leads to who is next. A dashed line runs for as
long as Stephen waits: orange for you, grey for GitHub. TIDE-12, Sam and version 1.4 are examples.

Five have a column **Your tasks**: what waits for what, after the step with the same number. Lines meet at an arrow when they
let a task start, and at a ring when they let it be Done. The shapes are [those in the task list](tasks.md#see-what-a-task-waits-for).

Two things are true in every case. You or your agent act on GitHub, never Stephen, because it can only read there. And GitHub
only tells Stephen that there is news. Stephen then reads what changed.

## A pull request merges

An agent has finished some work and opened a pull request for it.

<picture>
<source media="(max-width: 640px)" srcset="images/case-merge-phone.svg">
<img src="images/case-merge.svg" width="806" alt="You, Agent, GitHub and Stephen, from an opened pull request to a task that is Done, and which tasks wait after each step">
</picture>

1. <b class="who agent">Agent</b> opens a pull request with the task's key in its title or branch, such as "Fix the tide chart (TIDE-12)".
2. <b class="who stephen">Stephen</b> links it to TIDE-12, which is in Doing.
3. <b class="who github">GitHub</b> runs the checks. The task shows whether they pass.
4. <b class="who you">You</b> merge it on GitHub.
5. <b class="who stephen">Stephen</b> moves the task from Doing to Verify.
6. <b class="who agent">Agent</b> gives evidence for each Done-when check, such as the test run.
7. <b class="who you">You</b> read it and press **→ Done**. An agent can do that too, once every check has evidence.
8. <b class="who stephen">Stephen</b> marks the task Done.

TIDE-14 waits for TIDE-12. The merge alone doesn't free it: TIDE-12 has to be Done.

- With several pull requests on a task, it moves when the last open one merges.
- A task in Ready moves too. Merges from before you connected GitHub count for a task in Doing.
- Each merge counts once. If you take the task back to Doing, it stays there.
- Pull requests from forks don't link themselves. If you remove a link, it stays removed.

## A pull request waits for you

Nothing moves until you look at it, so Stephen puts it where you look first.

<img src="images/case-review.svg" width="520" alt="You, Agent, GitHub and Stephen, from an opened pull request to one that has left your list">

1. <b class="who agent">Agent</b> opens a pull request in your name and asks nobody else to review it.
2. <b class="who stephen">Stephen</b> lists it in **Needs you** on Home.
3. <b class="who github">GitHub</b> runs the checks.
4. <b class="who you">You</b> review it and merge it on GitHub.
5. <b class="who stephen">Stephen</b> takes it off your list.

- A pull request that asks for your review, or is assigned to you, is listed too, whoever opened it.
- If your agent asked somebody else to review, it's their turn and Stephen leaves it out, until
  they have reviewed it or [commented](#someone-comments-on-your-pull-request).
- Drafts are never listed.

## Someone comments on your pull request

An agent opened a pull request in your name and asked Sam to review it.

<img src="images/case-comments.svg" width="520" alt="You, Agent, GitHub and Stephen, from two review comments to a pull request that has left your list">

1. <b class="who github">GitHub</b> has two review comments from Sam.
2. <b class="who stephen">Stephen</b> lists the pull request in **Needs you**, with "2 unresolved".
3. <b class="who you">You</b> ask an agent to deal with them.
4. <b class="who agent">Agent</b> pushes the changes.
5. <b class="who you">You</b> resolve both conversations on GitHub, and ask Sam to look again.
6. <b class="who stephen">Stephen</b> takes it off your list: it's Sam's turn.

- If you don't ask Sam again, the pull request stays on your list, without the count, for you to merge.
- Comments by people outside the repository don't count. Those by bots do.
- Agents see how many are unresolved, but not what they say. They read that on GitHub.

## A task waits for a build

"Send 1.4 to testers" can't start before 1.4 is built.

<picture>
<source media="(max-width: 640px)" srcset="images/case-build-phone.svg">
<img src="images/case-build.svg" width="806" alt="You, Agent, GitHub and Stephen, from a task that needs a build to one that has started, and which tasks wait after each step">
</picture>

1. <b class="who agent">Agent</b> makes the task wait, because you said: "This task has to wait for the release build of v1.4.0."
2. <b class="who stephen">Stephen</b> holds the task back. Agents don't get it as the next task.
3. <b class="who you">You</b> push the tag v1.4.0.
4. <b class="who github">GitHub</b> runs `release.yml`, and it passes.
5. <b class="who stephen">Stephen</b> frees the task and lists the files the build made under its artifacts.
6. <b class="who agent">Agent</b> asks what is next, gets the task and starts it.

TIDE-12, "Send 1.4 to testers", also waits for TIDE-9, which is Done. TIDE-14 waits for TIDE-12, so it still can't start when the
build passes.

To set it up yourself, open the task, press the **+** beside **Links** and choose **Wait for a build**. Enter the workflow's file and
the branch, tag or commit it runs on, such as `release.yml` and `v1.4.0`. Or paste the address of one run,
here or as a link.
If the project has several repositories on GitHub, choose the one that has the workflow.

- On a branch or tag, only a run that ends after you started waiting counts. Runs from forks never do.
- Once it has passed, a later run that fails doesn't hold the task back again.
- The files stay on GitHub. Stephen links to them and says which day GitHub deletes them.

How that looks in the task list: [See what a task waits for](tasks.md#see-what-a-task-waits-for).

## The build fails

The same task, but `release.yml` stops halfway.

<picture>
<source media="(max-width: 640px)" srcset="images/case-build-fails-phone.svg">
<img src="images/case-build-fails.svg" width="806" alt="You, Agent, GitHub and Stephen, from a failed build to a task that can start, and which tasks wait after each step">
</picture>

1. <b class="who github">GitHub</b> reports that the run failed. One that was cancelled or timed out counts too.
2. <b class="who stephen">Stephen</b> moves the task to **Needs you**, with the workflow and the job that failed.
3. <b class="who you">You</b> fix the cause, or ask an agent to, and run the workflow again on GitHub.
4. <b class="who github">GitHub</b> starts the new run.
5. <b class="who stephen">Stephen</b> puts the task back where it was, waiting for the build.
6. <b class="who github">GitHub</b> finishes the run, and this time it passes.
7. <b class="who stephen">Stephen</b> frees the task.

While TIDE-12 needs you, TIDE-14 waits behind it.

- This happens to a task in Ready or Doing. One in Later stays there.
- Each failed attempt moves the task once. If you send it back to Ready yourself, it stays there until the build fails again.
- If the task needs you for something else already, that step stays.

## A release closes a milestone

Everything planned for 1.4 is done, and you ship it.

<picture>
<source media="(max-width: 640px)" srcset="images/case-release-phone.svg">
<img src="images/case-release.svg" width="806" alt="You, Agent, GitHub and Stephen, from the last finished task to a closed milestone, and which tasks wait after each step">
</picture>

1. <b class="who agent">Agent</b> finishes the last open task of the milestone.
2. <b class="who you">You</b> publish the release v1.4.0 on GitHub.
3. <b class="who github">GitHub</b> has the release out.
4. <b class="who stephen">Stephen</b> closes the milestone and lists the release under what came out of it.

The ring is the milestone. Its three tasks are in, and the release is the last line. The app doesn't draw milestones this way.

- `v1.4.0` closes a milestone called **1.4** or **LucidHarmony 1.4**. If it fits two, it closes neither.
- If tasks are still open, the milestone stays open. The standup on Home offers to close it and asks where they go.
- Drafts and pre-releases don't count, nor do releases from before the milestone was made.

## A security alert becomes a task

GitHub finds a package with a known weakness in your repository.

<picture>
<source media="(max-width: 640px)" srcset="images/case-alert-phone.svg">
<img src="images/case-alert.svg" width="806" alt="You, Agent, GitHub and Stephen, from a security alert to a task that is Done, and which tasks wait after each step">
</picture>

1. <b class="who github">GitHub</b> raises an alert about the package.
2. <b class="who stephen">Stephen</b> makes a task for it, with the label **security** and a link to the alert.
3. <b class="who agent">Agent</b> picks it up, updates the package and opens a pull request.
4. <b class="who you">You</b> merge it.
5. <b class="who github">GitHub</b> sees that the package is safe and marks the alert as fixed.
6. <b class="who stephen">Stephen</b> moves the task to Done, with the alert as evidence.

TIDE-15 is the new task. It has one Done-when check, and GitHub's "fixed" is the evidence for it.

Turn on Dependabot alerts, code scanning and secret scanning in the repository's settings on GitHub. Stephen shows what they find.

- There is one task for each package to update, each code scanning rule and each leaked secret.
- Critical and high ones go to **Ready** with that priority, and so do leaked secrets. The rest wait in **Later**.
- A leaked secret is fixed when you close its alert on GitHub as revoked.
- If you dismiss the alerts on GitHub, the task is dropped with the reason you gave there. If you drop the task in Stephen, it doesn't
  come back for the same alerts, but they stay open on GitHub.
- If you added checks of your own that have no evidence yet, the task goes to Verify instead of Done.
- With many alerts, the worst 20 come first and the others follow on later days. Findings that aren't about security make no tasks.
