# How Pivot works inside

The technical design as built. A pull request that changes any of this changes this page too ([CLAUDE.md](../CLAUDE.md)).
For what the words mean and how to run Pivot, see the [README](../README.md); for the MCP tools, see
[Connect your agents](agents.md).

## The parts

```mermaid
flowchart LR
  Browser -->|site and /api| CF[CloudFront]
  Agent[Agent, MCP client] -->|/mcp, /oauth| CF
  CF --> S3[(S3: web app)]
  CF --> HTTP[HTTP API]
  HTTP --> API[API Lambda]
  API -->|Data API| DB[(Aurora PostgreSQL)]
  API -->|import jobs| Q[SQS] --> Importer[Importer Lambda]
  Importer -->|Data API| DB
  Importer -->|GET only| Jira
  API -->|reads pull requests| GitHub
  GitHub -->|webhooks| CF
  API --> Live[(DynamoDB: live updates)]
  Importer --> Live
  Browser <-->|WebSocket| WS[WebSocket API]
  WS -->|connect| Connect[Connect Lambda] --> Live
  API -->|version number| WS
  Importer -->|version number| WS
```

One CloudFormation stack holds all of it, named `Pivot` unless `PIVOT_STACK` says otherwise. There are no stages: a copy to
try things on is the same stack under another name. An app with its own domain also has a small certificate stack in
us-east-1, and the public website is a separate stack, `PivotWebsite`.

Choices everything else depends on:

- **Idle costs nothing much.** Aurora pauses after 30 minutes without a query (5 or 15 with a smaller
  [size](#database-size)) and takes about 15 seconds to wake. So an open tab may never query it on a
  timer. The one scheduled job is the nightly export.
- **One API program.** The app's REST routes and the MCP tools are in the same Rust Lambda and use the same data layer
  (`services/db`), so a rule is written once.
- **The command line has no API of its own.** `cli/pivot.mjs` is one file without dependencies that calls the MCP tools, so every
  rule stays on the server. It keeps nothing on disk: its session is an id in `PIVOT_SESSION`.
- **No AI inside.** Agents connect to Pivot. It calls no model.
- **Lambdas stay out of the VPC.** They reach Aurora only through the RDS Data API.
- **Migrations go first.** A deploy migrates the database before it updates the API and importer Lambdas, so a migration must
  also suit the code that is still running.

An EventBridge bus, a queue and a worker Lambda are deployed for domain events, but nothing publishes to them yet.

### Database size

`PIVOT_DB_SIZE` picks one of three scaling ranges at deploy (`DB_SIZES` in `infra/lib/config.ts`):

| Size | ACUs | Pauses after |
| --- | --- | --- |
| `nano` | 0 to 1 | 5 minutes |
| `small` | 0 to 2 | 15 minutes |
| `large` (default) | 0 to 4 | 30 minutes |

`nano` is Aurora's floor: a maximum has to be above 0.5 ACU, AWS says to use 1 or more, and 300 seconds is the shortest pause.
A size changes nothing else about the cluster, so CloudFormation updates it in place, and a test holds that. All of them
start from 0 ACU, because any other minimum turns pausing off.

The limit a size runs into first is CPU, not connections: see [How many people a database size carries](load-test.md).

## Addresses in the app

The app is one page, so CloudFront answers any path without a file extension with `index.html`, and the app reads the
path (`web/src/app/store.ts`, *Addresses*, which lists them all). `/t/KEY` opens a task on its project's Tasks tab,
`/p/KEY` a project, and each other screen has a path of its own, such as `/history`. `/github/registered` and
`/github/installed`, where [GitHub](#github) sends people back, open Settings. Keys match in any case, and a task's old Jira
key still finds it. A bare `/` opens the screen last shown on this device.

Moving to another screen or opening a task adds a browser history entry, which also holds the exact screen, so Back
returns to where a task was opened from. Stepping through tasks with `j` and `k`, and changes that arrive from elsewhere
(a deleted task or project), replace the entry instead. Before sign-in the address stays as it is, so the app opens it
once signed in.

## A change from the app

1. The app applies the change on screen and calls `/api` with the Cognito ID token.
2. API Gateway checks the token. The Lambda finds the workspace from its `sub`.
3. The query runs in a transaction as the role `pivot_app`, confined to that workspace.
4. The other open tabs are told that something changed ([live updates](#live-updates)).

If Aurora is asleep, the API answers 503 and the app shows "Waking the database" and tries again. `/mcp` and `/oauth/token`
wait up to about 20 seconds instead, because agents don't retry well.

## A change from an agent

`POST /mcp` is Streamable HTTP: one JSON-RPC message, one JSON reply, no server stream. The Lambda checks the token before
anything else, and refuses every tool outside `READ_ONLY` (`services/api/src/mcp.rs`) for a read-only one. `initialize` with a
write token opens a session, whose id comes back in `Mcp-Session-Id`; log entries, links and artifacts are tied to it, and so is the [history](#history) of what it changed.

Clients keep that id for as long as they are connected, which can be days. So it names the connection, and
`pivot::live_session` finds the session that is live on it. `checkin` after `wrap_up` starts a new session on the same
connection (`sessions.connection`), so each keeps its own summary, log and links. `DELETE /mcp` ends the live one and never
wipes a summary.

`capture` can set the priority, Done-when checks, links and blockers of a new task in the same call. They are saved in one
transaction, so a bad link or blocker leaves no half-filed task.

Each task and project in a tool's reply gets a `url`, its [address in the app](#addresses-in-the-app). One pass over the
finished reply adds them (`add_urls` in `mcp.rs`), so a new tool has them too. `changes` leaves them out: its entries may be
about tasks that are gone.

`mcp.rs` holds the protocol, the token check and the list of tools. A tool's description and code are together in the file
of its feature, such as `mcp/milestones.rs`.

## Markdown

Descriptions, notes, log entries and steps are stored as they were written and rendered in the browser
(`web/src/data/markdown.ts`). Agents write most of it, sometimes from sources nobody checked, so it counts as untrusted:

- The parser (`marked`) only splits the text up. The page is built from a fixed list of elements and text nodes, never from an
  HTML string, so HTML in a log shows as text.
- Links lead only to `http`, `https` and `mailto` addresses, in a new tab. An image becomes a link, so opening a task fetches
  nothing from elsewhere.
- Code and tables wrap instead of scrolling.
- If any of that ever slips, the app's Content-Security-Policy is the second line (`contentSecurityPolicy` in
  `infra/lib/constructs/web.ts`): script only from the app's own files, no inline script, no plugins or framing, and
  connections only to the app, Cognito and the live-updates socket. That is why the theme script before first paint is
  `web/public/theme.js`, not inline. Styles may be inline, because Solid's templates set style attributes.

## Handoffs

Work passes from one session to the next, and between agents and you. These rules live in the database and `db::pivot`, so
the app and every agent get the same answer.

- **Where work stopped.** `checkin` returns the last ended session's summary, and for each Doing task its latest `next`, days
  without activity and linked PRs. A change, note, log entry or link counts as activity (`issues.updated_at`).
- **A step for you** is stored on the task: `needs_step`, `needs_where` and up to 4 `needs_choices`. `normalize_issue()` clears
  them when the task leaves Needs you.
- **Your answer** goes in `answered` and sends the task back to Ready in the same write. It is kept as a note too (a log entry
  if you told an agent). Agents see it in `checkin` and `start`; it clears once work starts.
- **Ready work** has one order everywhere: today's plan, priority, then rank. Tasks with an open blocker are left out and
  counted. The snapshot the app loads lists every such pair (`blocks`), so the list and the board can name an open blocker.
- **Two agents, one task.** `start` claims the task for its session (`issues.claimed_by`, 0017_claims.sql) in the same
  transaction that moves it to Doing, after locking the row, so of two sessions starting it at once exactly one wins. The
  other gets an error naming the holder's agent, device and branch. A claim lapses when its session ends or does nothing
  on the task for an hour (nothing in `changes` for that session and task), because clients often vanish without ending
  their session. `takeOver: true` replaces a live claim, for when the human says so; the work log records whom it was taken
  from. Leaving Doing by any path drops the claim (a trigger), and a person moving a task in the app claims nothing.

With [GitHub](#github) connected, `checkin` and `standup` say how each linked PR stands, and a merge moves the task to Verify.
Without it, the agent checks with its own access and proposes Verify.

## Sign-in and tokens

| Who | Sends | Checked by | Reaches |
| --- | --- | --- | --- |
| The web app | Cognito ID token | API Gateway | `/api` |
| An agent with a token | `pvt_…`, made in Settings | the API Lambda | `/mcp` |
| An app that signs in, such as claude.ai | `pvto_…`, from OAuth | the API Lambda | `/mcp` |
| A tab opening the WebSocket | one-time ticket | the connect Lambda | live updates |
| GitHub, with news | a signature made with the webhook secret | the API Lambda | `/hooks/github` |

Pivot is its own OAuth 2.1 server for `/mcp` (`services/api/src/oauth.rs`), because Cognito has no dynamic client
registration and claude.ai needs it. People still sign in with Cognito.

1. The client finds the endpoints under `/.well-known/` and registers at `/oauth/register`. Nothing is stored: the client id
   is the registration itself, encoded.
2. It opens `/oauth/authorize`, a page of the web app. The person signs in, sees the address they will be sent to, and picks
   Read and write or Read only.
3. The client trades the one-time code (5 minutes, PKCE S256) at `/oauth/token` for an access token (1 hour) and a refresh
   token (lapses after 90 days without use).
4. Each refresh replaces both. The old pair works for another 60 seconds, for lost replies. Using a code twice, or an old
   refresh token after that, ends the connection.

A connection is a row in `api_tokens`, like a personal token, in the workspace of whoever pressed Allow. It is listed and
revoked in the same place. Only SHA-256 hashes of tokens are stored.

## Workspaces

Every verified sign-up gets its own workspace on its first call. It starts empty. Home offers the demo projects, which
`projects.demo` marks so that they can be removed together; nothing adds them unasked.

The workspace always comes from who is calling. Row-level security confines each transaction to it, and foreign keys between
tenant tables include it. [Workspaces and tenancy](../README.md#workspaces-and-tenancy) in the README has the full list and
the tests that hold it.

## Milestones

A milestone is a name, what done looks like, an optional date and a state (open, done, dropped). It has no start date and no
forecast: Pivot has no estimates to base one on.

- **The current one** of a project is the open one due first; those without a date come last. Nothing stores it.
- **Progress** counts tasks by status, leaving out dropped ones. The app counts from its own copy (`progress()` in
  `rules.ts`); agents get the same numbers from SQL (`milestone_progress`).
- **The standup speaks up** when a milestone is late, due within 7 days with open work, or has every task done but is
  still open. The rule is in both `milestone_advice` (`pivot/milestones.rs`) and `milestoneAdvice` (`rules.ts`), since Home works
  without asking the server.
- **`whats_next` leans toward it**: after today's plan and high priority come the tasks of a milestone that is late or due
  within the same 7 days, then your order. `checkin` gives each open milestone's days left and progress.
- **Closing** places what is still open first. The app asks where each open task goes, moves them, then closes the
  milestone, and undoes all of it in one step. Over MCP, `milestone_update` closes it and returns the open tasks left in it
  and its artifacts.
- **Artifacts** belong to a milestone directly. The `artifact` tool files one under its task's milestone unless told
  otherwise; it stays there if the task moves.
- **In the histories**, a line marks where a milestone was reached. The app draws it from `closed_at` and counts what is in
  the milestone now, so it changes if tasks are moved later. It isn't an entry; the entry is the change of state.

## Limits

A stack that strangers can sign up to needs limits that hold without the operator watching. They come in layers, cheapest
first, so that traffic without an account never reaches the database and one workspace can't keep it scaled up.

- **Request size.** The API refuses a body over 512 KB (`MAX_BODY` in `services/api/src/main.rs`).
- **Tokens are checked for shape first.** `/mcp` refuses anything that isn't `pvt_` or `pvto_` and 64 hex digits before it
  looks the token up, so junk can't wake Aurora.
- **Text has a length cap.** Every text field people or agents write has a CHECK constraint (0020_limits adds the ones that
  were missing: project, milestone, profile and workspace names, labels, Done-when checks, place paths). A violation
  comes back as 400 naming the field.
- **Plans.** `workspaces.plan` is `own` (no quotas) or `free`. A new workspace takes the column's default, which the ops
  Lambda sets from `PIVOT_PLAN` on each deploy. On `free`, `enforce_quota` triggers refuse a row past the plan's limit
  (`plan_limit()`): 3 active projects (demo, Spark and Shelf projects don't count), 300 tasks besides the demo ones, 200
  notes and log entries a task, 50 links a task, 20 places, 200 artifacts, 100 tracks and milestones a project, 3 agent
  connections. The refusal is SQLSTATE 53400, which the API returns as 403 with a message that says what to do.
- **A Free stack** (`PIVOT_PLAN=free`) also counts each token's agent calls in the DynamoDB table, before any query: 60 a
  minute and 2,000 a day, then 429 with `Retry-After`. It leaves out the Jira import and GitHub (the one-time
  import of GitHub or Linear issues stays, and stops at the 300-task quota), allows 3 notification
  devices, holds the API Lambda to 20 at once, and keeps nightly exports 35 days.

## Live updates

A change made by an agent, another tab or an import shows in every open tab within a few seconds, without a reload. The
server only says that something changed. The tab then reads the new state through `/api`, with the same checks as any read.

```mermaid
sequenceDiagram
  participant T as Open tab
  participant A as API Lambda
  participant D as DynamoDB
  participant W as WebSocket API
  T->>A: POST /api/live (signed in)
  A->>D: store ticket (60 s, one use)
  A-->>T: address, ticket, version
  T->>W: connect with ticket
  W->>D: connect Lambda takes the ticket, notes the connection
  Note over A: an agent's write succeeds
  A->>D: add 1 to the workspace's version
  A->>W: send { v, from } to each connection
  W-->>T: { v, from }
  T->>A: fetch the new state
```

- **Tickets** exist because a browser can't send its sign-in with a WebSocket. The API picks the workspace.
- **Versions** count a workspace's changes. A tab also asks for the version when it connects, every 5 minutes, and when it is
  shown again, so a missed message is caught up on.
- **`from`** names the tab that made the change, so it doesn't fetch its own.
- **Hidden tabs** disconnect after a minute.
- **DynamoDB, not Aurora**, holds tickets, connections, versions and each account's workspace (`services/live/src/lib.rs` has
  the keys). An open tab that is only waiting never wakes the database.
- **Failure is harmless.** The write is already saved. Announcing it gets 2 seconds at most, and an error is only logged.
- **A failed read is tried again** after 2, 10 and 30 seconds (`web/src/data/retry.ts`), then waits for the next change or
  check. It never goes on for ever, so it can't keep the database awake.
- **Typing is safe.** New data is merged by id, and a half-typed field keeps its text (`web/src/app/typing.ts`).
- **Changes are shown, not just applied.** If every new or moved task is out of sight, the page scrolls to the latest one
  before it animates (`web/src/app/motion.ts`). It stays put while you type, drag or have a dialog open, and it never leaves
  the view you are in.
- **An open History does the same** (`animateHistory` there): a new entry lands with a splash, and a session that went on
  glows. The page scrolls to it only if you haven't scrolled, pressed or typed for 10 seconds. Until then it keeps your place.
  A task's own history, at the end of its panel, never scrolls the panel.
- **What a page loads by itself is read again** on the same signal (`web/src/app/reread.ts`): the agents and GitHub status in
  Settings, the first steps on Home, "Since yesterday" and Cost. New sessions and agents are pointed out, but never scrolled to.
- **Times move on by themselves.** "5 min so far", "2h ago" and "today" follow a clock in the tab (`web/src/app/clock.ts`), and a session that has
  been quiet for an hour turns into "Didn't wrap up" by the same rule as in SQL. Neither asks the server. The counts in the
  sentence on top come from the server, so they follow with the next change. A tab open since yesterday fetches today's plan
  when you come back to it, not at midnight.
- **A new version of the app** is offered with a Reload button (`web/src/data/build.ts`). The tab reads `/index.html` every 10
  minutes, and when you come back to it, and compares the names of the built files, which change with their content. That is
  one static file from CloudFront: no Lambda, no database.
- **Asking for a refresh** (`refreshNow` in `web/src/app/store.ts`) is the fallback, because an app opened from the home
  screen has no reload button. **Refresh** in the account menu and the command bar does it everywhere. Pulling down does it
  only in an installed app (`web/src/app/pull.ts`); in a browser tab the browser's own gesture stays. It waits for saves on
  their way, then looks for a new version and reloads into it. If there is none, or a field you typed in still has text, it
  reads the data again instead, and shows the Reload button for a new version. It may wake the database, since someone asked,
  and it says so if it fails. Reads run one at a time, so an older answer never replaces a newer one.
- **A pull never competes with scrolling.** It needs one finger, moving down first, in a pane that is at its top. Typing, an
  open dialog, selected text and a long press (dragging) rule it out. The first move decides, because iOS doesn't give up a
  scroll it has started. The disc floats over the pane, so nothing in the pane moves or scrolls inside it.

Every write path has to announce its change. REST does it in one middleware (`services/api/src/live.rs`), MCP after any tool
outside `READ_ONLY`, and the importer after each step. A token's first use is announced too (`authenticate` in `mcp.rs`), so an
agent that just connected shows at once. An open History view reads itself again on the same signal.

Rejected: polling, which would keep Aurora awake at about $0.09 an hour, and server-sent events from Lambda, which bill for as
long as a tab is open.

## Notifications

When an agent hands you a step, each device you turned notifications on for hears within seconds, with Pivot closed or open.
They are standard Web Push: free, with no app, email or chat account to set up.

1. **Turning it on** (Settings) asks the browser for an address at its maker's push service (Google, Mozilla, Apple or
   Microsoft). The API keeps it in the live-updates table, so nothing about devices needs Aurora.
2. **`needs_you`** (or an `update` to that status) saves the step, then encrypts the message for each device and posts it
   (`services/api/src/push.rs`, `services/push`). The agent's call waits 4 seconds at most, and a failure is only logged.
3. **The service worker** (`web/public/sw.js`) shows it. Clicking it opens the task.

- **The push service can't read it.** The message is encrypted for that one browser (RFC 8291). The service sees the address,
  the time, the size and a random task id.
- **No database wake-up.** The agent's own write has it awake already. Without devices, the database isn't asked at all.
- **Muting** is per project (`projects.notify`). Shelved projects are quiet too. Changes you make yourself send nothing.
- **The signing key** (VAPID) is derived from the sealing secret, under its own name. Replacing that secret ends every
  device's notifications until it opens Pivot and signs up again.
- **Only push services are called.** The address comes from the browser, so the server checks it against a fixed list, when it
  is saved and again when sending.
- **Devices are forgotten** when you turn them off or sign out, when the push service says they are gone, or after 180 days
  without opening Pivot there.

Rejected: email, where every new account would have to be verified before it could get one, and Slack, which needs an app
installed per workspace.

## GitHub

Tasks show how their pull requests stand: draft, open, merged or closed, and whether checks pass. It is read-only and it isn't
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
  A->>G: read pull requests and checks
  A->>P: save, link, move to Verify
  A-->>T: { v }, as for any change
```

- **Each workspace has its own GitHub App**, private to its owner. Settings posts a filled-in form to GitHub (an app
  manifest) with a one-time state tied to the workspace, and GitHub sends back a code that the API trades for the app's keys. The app may
  read pull requests, checks and repository names, and has no write permission.
- **The keys** are sealed with the workspace id, like the Jira token. To read, the API signs a token with the private key and trades it
  for one that lasts an hour, which it doesn't keep.
- **The client can send six kinds of request** (`guard.rs`), all to `api.github.com`, with no redirects. Four read. The other two, `POST`s without a body, trade the setup
  code and get the hour-long token.
- **When it reads**: the app opens, an agent calls `checkin` or `standup`, or a webhook said there is news. At most once a
  minute without news. An agent waits 3 seconds at most and then gets what was known. There is no timer.
- **Webhooks never touch Aurora.** GitHub gives up after 10 seconds and doesn't send again, and Aurora may need 15 to wake. So a webhook
  leaves a mark in the live-updates table and tells open tabs. With none open, the mark waits for whoever comes next. The
  table can be lost: each read writes the webhook's secret there again.
- **What it reads**: the 50 pull requests that changed last in each repository that is a Git place of a live project, linked ones
  still open besides, and the checks of the open ones it keeps. It keeps those on a task and those that wait for you.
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
- **Strangers get no say.** Anyone can open a pull request from a fork, so those never link themselves, and their webhooks are
  dropped. Agents never get a pull request's title, because it could carry instructions.
- **The copy isn't history.** `github_prs` can be read again at any time, so its changes leave no entries. Links and moves do,
  except the links made by the first read, which fills in the past.

Rejected: a personal token (it can't read checks when fine-grained, and can write when it isn't), polling on a timer, and one
shared app, which would put every deployment behind one key.

## History

Every change leaves an entry in the `changes` table: what it was, when, who did it, and the values before and after. The app's
**History** views, the MCP `changes` tool and exports all read it (`services/db/src/changes.rs`).

- **Triggers write it** (`0013_changes.sql`), in the transaction that makes the change. A write path can't forget it, and a
  change that is rolled back leaves nothing. A new table people or agents write to needs a trigger there.
- **Who** comes from the transaction. `Db::begin_as` takes the caller and sets the member, the token and the MCP session for the
  triggers to read. `begin_ws`, for work nobody asked for, records "system", and `begin_github` records "github".
- **Append only.** The request role may add and read entries, not edit or delete them.
- **It outlives what it describes.** An entry holds names, not only ids, and no foreign key to the project or task. Deleting a
  task leaves its history, text included, until the workspace itself goes.
- **One entry for one act.** Deleting a project is one entry, not one per task in it. A Jira import is one entry
  (`Db::begin_bulk` turns the triggers off, and `changes::imported` adds the line). Demo projects leave none when they are added.
- **When a milestone was reached** is on the milestone itself (`closed_at`, set by a trigger when it leaves Open), so a view
  doesn't have to search the history for it.
- **Not recorded**: reordering, Today, your own preferences, the Jira and GitHub connections, how pull requests stand, and reading.

`changes` over MCP returns the net effect on each task rather than every step, so "what changed since Monday" fits in an
agent's context. "Monday" and "3d" are read in SQL (`history_time`), in the member's time zone.

### By session

The same entries, told by who sat down to do what (`services/db/src/sessions.rs`, `0015_sessions.sql`). `GET /api/history`
returns it a page at a time for the app, and `changes` nests it under `sessions`.

- **An item is a session**, with its changes, or a run of changes made outside one: the person's in the app, or an import's.
  A run ends after 30 quiet minutes.
- **State** is worked out when read: `wrapped` if it left a summary, `running` if it was heard from in the last hour, else
  `stopped`. A session that changed nothing and left no summary is left out: clients open one each time they connect.
- **Sessions from before history was kept** have a summary and no changes.
- **Waits** run from the moment a task goes to Needs you until its next change of status. A task that was there before
  history was kept has waited since its last update at least.
- **`by` and `kind`** filter the entries first (`made_by` and `change_is` in SQL), and the items are what is left. The counts
  in `summary` use the same functions, so a count and its filter can't disagree.
- **Last looked** is when the person last had History open (`POST /api/history/seen`, on opening and leaving it). Coming back
  within 30 minutes is the same visit, so a reload doesn't empty "since you last looked". It isn't a change: nothing is
  recorded and no other tab is told.
- **The app** draws it as the river (`web/src/app/River.tsx`; the words and lanes are plain functions in
  `web/src/data/river.ts`). The sentence on top is made from the counts, with no AI, and pressing a count asks the API for that
  `kind`. The page sends back the moment it began counting from (`looked`), so a long visit doesn't start over when a live
  update arrives. Project **History** tabs and a task's own history list the entries one by one.
- **Home** asks the same endpoint for sessions only (`agents=true`) since yesterday, and shows each with its tasks and cost
  (`web/src/app/Recent.tsx`). It asks again only when something was saved, so an idle tab stays quiet.
- **Cost** (`GET /api/costs`) sums what sessions reported to `wrap_up`, by project and by the week they started in, in the
  member's time zone. It counts the sessions that reported and all that did something, because a sum without that would
  look complete. There is no cost per task: a session touches several tasks and reports one number.
- **Agent names** are shown without the version that clients send ("claude-code 2.1.357" is "Claude Code"). The table keeps
  what was sent.

## Export

`GET /api/export` returns one part (tasks, notes, history and so on) a page at a time, because a Lambda reply is capped. The
browser puts the pages together as JSON or CSV (`web/src/data/export.ts`) and nothing is stored on the way. The parts are a fixed
list with no tokens, Jira credentials or GitHub keys in it. Changes made while an export runs may or may not be in it. There is no MCP
tool for it: a whole project would flood an agent's context.

This is separate from the nightly backup, which holds every workspace and is for restoring.

## Jira import

The API puts a job on a queue. The importer reads Jira page by page, saves its place with each page, and queues itself again
before it runs out of time. It can only send `GET`. The README has [the rules and the mapping](../README.md#import-from-jira-read-only).

## GitHub and Linear import

This is a one-time copy, so it has no job, queue or stored token. The browser asks `POST /api/import/issues` for a page (100 issues),
then for the next until there is none, and sends the token each time. If the tab closes, what came in stays, and importing again
goes on from there.

- **No duplicates.** A task's id is derived from the workspace, the tracker and the issue's id there. `db::tracked` adds only ids
  that aren't here, so it never changes a task that is.
- **Read-only.** The `trackers` crate can send four requests, all reads. Linear's API is GraphQL, where a read is a `POST`, so the two
  queries are constants and what varies goes in their variables ([the test](../services/trackers/tests/read_only.rs)).
- **Strangers' issues wait.** Anyone can open an issue in a public repository, and agents work on what is Ready. An open issue by
  someone who isn't an owner, member or collaborator lands in Later until you move it.
- **History** gets one entry per page ("100 issues from GitHub (me/app)"), in the same transaction as the tasks.

## Logo and icons

`logo.ts` holds the logo's shape, a P that turns around a point. The app, the website and the picture shown for shared links
draw it from there. `bun scripts/icons.ts` redraws the favicons and home-screen icons, which are checked in; a deploy of the
app also clears them from CloudFront. The mark is blue with an amber dot, in lighter shades on dark.

## Versions and releases

`VERSION` holds the current version. The API reports it (`/api/health` and MCP's `serverInfo`) and the app shows it in
Settings; the versions in `Cargo.toml` and the `package.json` files mean nothing. `CHANGELOG.md` holds the notes, and the
website turns it into `/releases/`.

Every day at 16:00 UTC a GitHub workflow (`release.yml`) runs `scripts/release.ts`:

1. It finds the pull requests merged since `VERSION` last changed and takes the bullets under **Release notes** in each
   description, as they read at that moment. "None" adds nothing. Without the section, the title stands in.
2. With no notes there is no release. If every note starts with "Fix" the patch number goes up, otherwise the minor one.
   A major version is started by hand: Actions, release, Run workflow.
3. It commits `CHANGELOG.md` and `VERSION` straight to `main`, then tags `v1.2.3` and makes a GitHub release.

A release deploys nothing. The app and the website change when their owner next deploys them.

## Where data is

| Store | Holds | If lost |
| --- | --- | --- |
| Aurora | everything people and agents write | 35 days of point-in-time restore, plus the nightly export |
| Backup bucket (S3) | nightly JSON export of every table, kept 365 days | kept when the stack is deleted |
| Cognito | accounts and passkeys | people sign up again; see [release](../README.md#commands) |
| DynamoDB | live-update tickets, connections, versions | nothing: tabs reconnect |
| Secrets Manager | the database login, the key that seals Jira tokens | connect Jira again |
