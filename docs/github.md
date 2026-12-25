# Connect GitHub

Tasks then show how their pull requests, builds and releases stand, and move by themselves when something happens on GitHub.
[GitHub, case by case](github-cases.md) shows who does what.

## Set it up

In **Settings**, under **GitHub**, choose **Connect GitHub**. GitHub asks you twice: to create an app that only you can use,
and to choose the repositories it may read. If your repositories are in an organization, say so first. Then give each project
its repository, such as `github.com/me/app`, under **Places** in its **Project** tab. (Agents add it when they check in.)

<img src="images/github.webp" width="560" alt="Settings: GitHub connected, with two repositories">

## What you see

- **A task's links** say whether each pull request is a draft, open, merged or closed, and whether its checks passed.
- **Put a task's key in the title or branch**, such as "Fix the import (TIDE-12)", and the pull request links itself. If you
  remove the link, it stays removed. Pull requests from forks don't link themselves.
- **Needs you** lists the [pull requests that wait for you](github-cases.md#a-pull-request-waits-for-you).
- **Tasks move by themselves** when a pull request [merges](github-cases.md#a-pull-request-merges) or a
  [build](github-cases.md#a-task-waits-for-a-build) ends.

A task's links, with one pull request merged and one still running its checks:

<img src="images/prs.webp" width="460" alt="Links of a task: a merged pull request with checks passed, and an open one with checks running">

News shows up within seconds while Stephen is open. If it is closed, Stephen catches up when you open it or an agent checks in.

## What Stephen may read

Stephen only reads: it can't merge, comment, start a build or change anything on GitHub.

GitHub's form lists what the app may read. **Contents** is there for releases, because GitHub has no permission for those alone.
It covers code too, but Stephen has no request that reads code.

## Reconnect

If Settings says the app may not read something, it was made before Stephen asked for that. Until you reconnect, what worked before
keeps working.

1. <b class="who you">You</b> choose **Reconnect** in **Settings**, under **GitHub**.
2. <b class="who github">GitHub</b> makes a new app and asks which repositories it may read.
3. <b class="who stephen">Stephen</b> uses the new app from then on. The links on your tasks stay.
4. <b class="who you">You</b> delete the old app in GitHub's settings.

## Rename a repository

If you rename a repository on GitHub, its pull requests and the links on your tasks follow the next time Stephen reads
GitHub. History says so. The address under **Places** stays as it was and keeps working. You can add the new one, but open
Stephen once after the rename before you remove the old one.

## Disconnect

**Disconnect** makes Stephen forget the app's keys. Delete the app itself in GitHub's settings.
