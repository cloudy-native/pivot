# GitHub

Tasks show how their pull requests stand: draft, open, merged or closed, whether checks pass, and how many review threads are unresolved. It is read-only and it isn't
issue sync: GitHub issues, boards and labels stay on GitHub. The client is `services/github`, the routes and timing are in
`services/api/src/github.rs`, and what it means for tasks is in `services/db/src/github.rs` (`0018_github.sql`).

```mermaid
sequenceDiagram
  participant G as GitHub
  participant A as API Lambda
  participant D as DynamoDB
  participant T as Open tab
  participant P as Aurora
  G->>A: POST /hooks/github/{id}, signed
  A->>D: mark: there is news
  A-->>T: { github: true }, over the WebSocket
  T->>A: POST /api/github/refresh
  A->>D: take the mark (one tab gets it)
  A->>G: read pull requests, checks and review threads
  A->>P: save, link, move to Verify
  A-->>T: { v }, as for any change
```

- **Each workspace has its own GitHub App**, private to its owner. Settings posts a filled-in form to GitHub (an app
  manifest) with a one-time state tied to the workspace, and GitHub sends back a code that the API trades for the app's keys. The app may
  read what `PERMISSIONS` lists (pull requests, checks, workflow runs, contents and three kinds of alerts) and has no write
  permission. `contents` is for releases, which have no permission of their own. It covers code as well, but no request on the
  client's list reads code, and a test holds that.
- **An app keeps the permissions it was made with.** Each read compares them with the list and notes what is missing
  (`github_connections.lacks`). Settings then offers Reconnect, which goes through the same form and replaces the connection when
  the new app exists. Changing the old app by hand would take eight menus, and then an approval on the installation.
- **The form leaves the app**, so the Content-Security-Policy has to name `github.com` under `form-action`. A browser that
  refuses a form says nothing on the page, so `web/src/app/postForm.ts` listens for the refusal, and gives up if GitHub hasn't
  opened after 20 seconds. What went wrong stays in the GitHub section of Settings until the next try.
- **The keys** are sealed with the workspace id, like the Jira token. To read, the API signs a token with the private key and trades it
  for one that lasts an hour, which it doesn't keep.
- **The client can send fifteen kinds of request** (`guard.rs`), all to `api.github.com`. Thirteen read, four of them for [builds](builds.md) and three for [security alerts](alerts.md). The other two, `POST`s without a body, trade the setup
  code and get the hour-long token. One of the reads is a `POST` too: GitHub tells whether a review thread is resolved only in
  GraphQL. Its question is a constant (`THREADS`), and only the ids of the pull requests in it differ. A read follows one redirect, if it leads to the same read on `api.github.com` by the
  repository's number or new name. Any other redirect counts as a pull request the app can't see.
- **When it reads**: the app opens, an agent calls `checkin` or `standup`, or a webhook said there is news. At most once a
  minute without news. An agent waits 3 seconds at most and then gets what was known. There is no timer.
- **Webhooks never touch Aurora.** GitHub gives up after 10 seconds and doesn't send again, and Aurora may need 15 to wake. So a webhook
  leaves a mark in the live-updates table and tells open tabs. With none open, the mark waits for whoever comes next. The
  table can be lost: each read writes the webhook's secret there again.
- **What it reads**: the 50 pull requests that changed last in each repository that is a Git place of a live project, linked ones
  still open besides, the checks of the open ones it keeps, and the [builds](builds.md) that tasks wait for. It reads
  the last 10 releases only of a repository whose project has an open [milestone](milestones.md) without one, and [security alerts](alerts.md) once a day or when there is news about them. It keeps those on a task and those that wait for you.
- **Links by key.** A task's key in a pull request's title or branch links it, if the task's project has that repository. The
  description isn't searched, since those mention other tasks. A link you remove stays removed (`github_links`).
- **Moving to Verify** takes a merge after the task was made, on a task in Ready or Doing, with no other linked pull request
  open. Each merge counts once, so a task you take back to Doing stays there. History says GitHub did it. Done-when checks
  are left alone.
- **Merges from before GitHub was connected** count too, in the first read, but only for a task in Doing that wasn't put there
  after the merge. A task in Ready may have been sent back on purpose. Workspaces that were connected before this
  rule get the same look once, at the first read after the deploy (`0019_github_past.sql`).
- **What waits for you** is an open pull request, not a draft, that asks for your review, is assigned to you, or was opened
  in your name (as agents do) with nobody else asked.
- **Unresolved review threads** make an open pull request in your name wait for you, whoever else was asked. A thread counts if
  someone who belongs to the repository, or a bot, began it. Only the first 100 threads are looked at, and only their number is kept,
  for agents too: the words are other people's. If they can't be read, the number known before stays. In someone else's
  pull request it's their turn, so the number shows on the task, but nothing waits for you.
- **An app made before review events were asked for** gets no webhook for a review. The number then follows with the
  next read.
- **Strangers get no say.** Anyone can open a pull request from a fork, so those never link themselves, and their webhooks are
  dropped. Agents never get a pull request's title, because it could carry instructions.
- **The copy isn't history.** `github_prs` can be read again at any time, so its changes leave no entries. Links and moves do,
  except the links made by the first read, which fills in the past.
- **A renamed repository** answers its old address with a redirect, and each pull request says what the repository is called
  now. When that isn't the name it was asked for by, `save` first gives `github_prs`, `github_links` and the links on tasks
  the new name (`rename` in `services/db/src/github.rs`), so pull requests don't link themselves again and a merge doesn't
  move its task twice. History gets one entry for each project, not one for each link. Places keep the old name, since an
  agent in a clone with the old remote finds the project by it; the redirect is followed at each read.
- **What it takes to notice a rename** is asking by the old name: for a place that has it, or a linked pull request that was
  open or isn't known. If the place gets the new name before any read, and nothing was open, the old links keep the old name
  and merged pull requests that name a task link themselves again.

Rejected: a personal token (it can't read checks when fine-grained, and can write when it isn't), polling on a timer, and one
shared app, which would put every deployment behind one key.
