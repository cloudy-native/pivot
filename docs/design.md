# How Stephen works inside

The technical design as built. A pull request that changes any of this changes these pages too ([CLAUDE.md](../CLAUDE.md)).
For what the words mean and how to run Stephen, see the [README](../README.md); for the MCP tools, see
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
  API -->|reads pull requests, builds and alerts| GitHub
  GitHub -->|webhooks| CF
  API --> Live[(DynamoDB: live updates)]
  Importer --> Live
  Browser <-->|WebSocket| WS[WebSocket API]
  WS -->|connect| Connect[Connect Lambda] --> Live
  API -->|version number| WS
  Importer -->|version number| WS
```

One CloudFormation stack holds all of it, named `Stephen` unless `STEPHEN_STACK` says otherwise. There are no stages: a copy to
try things on is the same stack under another name. An app with its own domain also has a small certificate stack in
us-east-1, and the public website is a separate stack, `PivotWebsite`. The website has one theme, light, so each picture in
`docs/images` exists once; the light, dark and system setting is the app's alone.

The home page's explainer video is a file of the website's own, not an embed from a video service, so the page's content
security policy stays at "this site only" and nobody else sees who watches. It loads when someone presses play.

Hosted sign-ups aren't open, so the website and the film's end card send people to the install guide to run a private
instance, and say that hosted sign-ups are coming soon. The button's words and address are `CTA` in `website/src/config.ts`.

The website also answers at its old address, pivot.dinsor.org, where a CloudFront function sends every page to the same one at
stephen.cloud.

### Names

The product was called Pivot until December 2026. These keep that name, because people don't meet them and changing them
would break something:

- **Stacks made before then**, `Pivot` and `PivotWebsite`, and what they hold. A stack with another name is a new, empty one, so the
  owner of a `Pivot` stack sets `STEPHEN_STACK=Pivot` in `infra/.env`. Without a setting the name is `Stephen`, and `app.sh` won't
  deploy that beside a `Pivot`. The names and descriptions of what a stack holds follow the stack's own name.
- **The variables CDK gives the Lambdas** (`PIVOT_URL`, `PIVOT_PLAN`, `PIVOT_NAME`), and the event sources `pivot.*`.
- **The database**: its name, also in a new stack, the role `pivot_app`, and functions such as `pivot_convert`. Migrations are never edited.
- **What browsers and files already hold**: `localStorage` keys, the demo's database, the `pivot-export` format, and the OAuth scopes
  `pivot:read` and `pivot:write` that connected apps ask for.
- **`PIVOT_EDGE_SECRET`**, which a hosted stack's API checks to [refuse calls that skip CloudFront](design/hosted.md#firewall).
- **`PIVOT_API_RESERVE`**, with which `app.sh` tells CDK that the account can't [reserve Lambdas](design/hosted.md#two-stacks-side-by-side).
- **`PIVOT_DB_NAME` and `PIVOT_DB_ADMIN`**, which `app.sh` passes to CDK so that it builds with the live database's names, and
  the tests' `PIVOT_TEST_PG`. Nobody sets these by hand, except the last.
- **Tokens** still start with `pvt_`. The command line also reads its settings under their old names, `PIVOT_URL` and so on.

The deploy settings in `infra/.env` are `STEPHEN_REGION`, `STEPHEN_DOMAIN` and so on. All but `STEPHEN_ACCOUNT` have an
older name. Those old names, `PIVOT_REGION` and so on, still work: `infra/scripts/env.sh` turns them into the new ones for
the scripts and prints a reminder, and `setting` in `infra/lib/config.ts` falls back to them. The environment wins over the
file whichever name each uses, then the new name wins over the old, so `STEPHEN_STACK=Stephen-test` can't be overruled by an
old line in the file.

Choices everything else depends on:

- **Idle costs nothing much.** Aurora pauses after 30 minutes without a query (5 or 15 with a smaller
  [size](#database-size)) and takes about 15 seconds to wake. So an open tab may never query it on a
  timer. The one scheduled job is the nightly export.
- **One API program.** The app's REST routes and the MCP tools are in the same Rust Lambda and use the same data layer
  (`services/db`), so a rule is written once.
- **The command line has no API of its own.** `cli/stephen.mjs` is one file without dependencies that calls the MCP tools, so every
  rule stays on the server. It keeps nothing on disk: its session is an id in `STEPHEN_SESSION`.
- **No AI inside.** Agents connect to Stephen. It calls no model.
- **Lambdas stay out of the VPC.** They reach Aurora only through the RDS Data API.
- **A deploy checks where it is going.** `app.sh` stops in an AWS account other than `STEPHEN_ACCOUNT`, and asks you to type the
  stack's name before it changes the live address (which breaks passkeys) or the live [plan](design/hosted.md).
- **Migrations go first.** A deploy migrates the database before it updates the API and importer Lambdas, so a migration must
  also suit the code that is still running.

An EventBridge bus, a queue and a worker Lambda are deployed for domain events, but nothing publishes to them yet.

### Database size

`STEPHEN_DB_SIZE` picks one of three scaling ranges at deploy (`DB_SIZES` in `infra/lib/config.ts`):

| Size | ACUs | Pauses after |
| --- | --- | --- |
| `nano` | 0 to 1 | 5 minutes |
| `small` | 0 to 2 | 15 minutes |
| `large` (default) | 0 to 4 | 30 minutes |

`nano` is Aurora's floor: a maximum has to be above 0.5 ACU, AWS says to use 1 or more, and 300 seconds is the shortest pause.
A size changes nothing else about the cluster, so CloudFormation updates it in place, and a test holds that. All of them
start from 0 ACU, because any other minimum turns pausing off.

The limit a size runs into first is CPU, not connections: see [How many people a database size carries](load-test.md).

## By feature

Each has a page of its own, in [`design/`](design):

| Page | About |
| --- | --- |
| [The app](design/app.md) | Addresses, saving a change, rendering Markdown, the logo |
| [Agents](design/agents.md) | A tool call, sessions, what passes between sessions and to you |
| [Accounts](design/accounts.md) | Sign-in, tokens, workspaces, limits |
| [The hosted app](design/hosted.md) | The stack strangers sign up to, beside your own; its settings and releases |
| [Milestones](design/milestones.md) | Which one is current, what closing does, releases that close one |
| [Live updates and notifications](design/live-updates.md) | How open tabs and devices hear about a change |
| [GitHub](design/github.md) | Pull request status, read-only |
| [Builds](design/builds.md) | A task that waits for a GitHub Actions workflow: states, and who tells whom |
| [Security alerts](design/alerts.md) | Alerts on GitHub that become tasks: which, when they are done, what is never read |
| [History and export](design/history.md) | The audit trail, sessions, export |
| [Imports](design/imports.md) | Jira, GitHub issues, Linear |
| [Versions and releases](design/releases.md) | Versions and release notes |

## Where data is

| Store | Holds | If lost |
| --- | --- | --- |
| Aurora | everything people and agents write | 35 days of point-in-time restore, plus the nightly export |
| Backup bucket (S3) | nightly JSON export of every table, kept 365 days | kept when the stack is deleted |
| Cognito | accounts and passkeys | people need new accounts; see [release](../README.md#commands) |
| DynamoDB | live-update tickets, connections, versions | nothing: tabs reconnect |
| Secrets Manager | the database login, the key that seals Jira tokens | connect Jira again |
