# Stephen

Where you and your AI agents manage projects together, with MCP front and center. New here? Read the docs at [stephen.cloud](https://stephen.cloud/docs/), or here: [using Stephen](docs/guide.md), [installing it](docs/install.md), [connecting an agent](docs/agents.md). Changing it? Start with [how it works inside](docs/design.md).

![Home: standup, Today, Needs you and projects](docs/images/home.webp)

**[Run your private instance today](#deploy-to-aws)**, in your own AWS account. Hosted sign-ups are coming soon. Serverless; idle cost is ~$0: everything bills per request.

## The model

- **Project**, with a lifecycle stage: Spark (idea) → Exploring → Building → Shipped, plus Paused (wake date or condition), Abandoned (with the reason, so it's revivable) and Retired. Each has a **brief** and **rules** that every agent session reads first, and its own **idle window** (default 14 days): Home and the agent's daily standup flag a live project idle past it and recommend pause, abandon or retire.
- **Track**: an optional line of work inside a project (Plugin, Website, Launch media). **Milestone**: an outcome to head for, with what done looks like and an optional date.
- **Task** or **bug**: Later → Ready → Doing → Needs you (with *where*: "Windows laptop") → Verify → Done, or Dropped (with a reason or the task that supersedes it). **Done when** checks take evidence; closing without it asks first (the app) or returns a warning (MCP), unless the project mutes check warnings.
- **Places**: where a project's work lives (local folder per device, git remote, iCloud/OneDrive folder, S3, live site), each with a description. Agents check in by git remote, then by path.
- **Artifacts**: outputs worth finding again (builds, docs, videos, sites), tied to a task, milestone and session, with status and expiry.
- **Sessions** and the **work log**: each agent session, what it did, on which device and branch, and what it cost. **Today**: a must/stretch plan; unfinished items carry over.
- **History**: a river of agent sessions across all projects, with what waited for you, down to each change: when, which person or agent did it, and the values before and after. A project or the whole workspace **exports** as JSON or CSV.

## Connect an agent (MCP)

Settings → Connect an agent creates a personal access token (`pvt_…`, read-only or read-write) and shows the client config. The server is Streamable HTTP at `https://<your Stephen>/mcp` (CloudFront proxies it to the API Lambda; the Lambda checks the token, no Cognito):

```sh
claude mcp add --transport http stephen https://<your Stephen>/mcp --header "Authorization: Bearer pvt_..."
```

claude.ai and other clients that sign in through a browser use OAuth instead: add `https://<your Stephen>/mcp` as a custom connector, sign in, and allow it ([steps](docs/agents.md#claudeai-web-mobile-claude-desktop)). Stephen is its own authorization server (`services/api/src/oauth.rs`), because Cognito has no dynamic client registration; people still sign in with Cognito, on the app's `/oauth/authorize` page. Access tokens last an hour, refresh tokens rotate, and only hashes are stored.

The tools, resources and prompts are listed in [Connect your agents](docs/agents.md#what-the-server-offers). Tasks from paused, abandoned and retired projects stay out of Needs you, Verify and Today. Read-only tokens see only the read tools.

## Deploy to AWS

One command builds everything and creates one CloudFormation stack in your account. Allow half an hour for the first deploy; much of it is AWS making the database and CloudFront.

### 1. Get ready

- An **AWS account** and the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), signed in. `aws sts get-caller-identity` should print the account you mean to use. The first deploy needs administrator access: it creates IAM roles, a VPC, a database and a user pool.
- [Node.js](https://nodejs.org) 22+ and [Bun](https://bun.sh) (version in `.bun-version`).
- [Rust](https://rustup.rs) and [cargo-lambda](https://www.cargo-lambda.info/), which cross-compile the server for arm64. No Docker.

```bash
brew tap cargo-lambda/cargo-lambda && brew install cargo-lambda   # or: uv tool install cargo-lambda
rustup target add aarch64-unknown-linux-gnu
```

### 2. Choose settings

```bash
cd infra && bun install
cp .env.example .env
```

`infra/.env` is read by every `bun run` command there and is not committed, so keep a copy: a later deploy has to use the same settings.

| Setting | What |
|---|---|
| `STEPHEN_REGION` | Region for the app, default `us-east-1`. Pick the one nearest you that has Aurora Serverless v2 and Cognito. A region that is off by default has to be enabled in the account first. |
| `STEPHEN_DOMAIN` | Optional: [the app's own address](#use-your-own-domain). Without it, the app answers on its CloudFront address |
| `STEPHEN_DB_SIZE` | Optional: [the size of the database](#choose-the-database-size), `nano`, `small` or `large` (the default) |
| `STEPHEN_PLAN` | Optional: `own` (the default) for your own stack, or `free` for a hosted trial that strangers sign up to: quotas per workspace, a limit on agent calls, no Jira import or GitHub ([limits](docs/design/accounts.md#limits)) |
| `STEPHEN_SIGNUPS` | Optional: `closed` (the default) refuses new accounts except [the ones you invite](#4-create-your-account); `open` lets anyone who can open the address make one. Existing accounts sign in either way |
| `STEPHEN_STACK` | Optional: the stack's name, default `Stephen`. Another name, such as `Stephen-test`, is [a separate copy](#try-a-change-on-a-copy) |

These started with `PIVOT_` before the product was called Stephen. The old names still work, with a reminder on each command; the new name wins if both are set, and a variable in the environment wins over the file under either name.

### 3. Deploy

```bash
bun run bootstrap      # once per account and region
bun run deploy
```

CDK lists the IAM changes and asks before it creates anything. At the end it prints the stack's outputs; **`WebUrl`** is your Stephen.

### 4. Create your account

New accounts are closed unless you open them, so invite yourself:

```bash
bun run ops invite you@example.com
```

Cognito emails you a temporary password (check spam; it comes from `no-reply@verificationemail.com`). Open `WebUrl`, sign in with it within 7 days, and choose your own. Home then walks you through connecting an agent. Invite the rest of your team the same way; each person gets [a workspace of their own](#workspaces-and-tenancy). Run it again for the same address to send a new password.

**To let anyone sign up**, as on a public hosted app, set `STEPHEN_SIGNUPS=open` in `infra/.env` and run `bun run deploy`. **Create account** then asks for an email address and a password, and emails a code. For strangers, set `STEPHEN_PLAN=free` too. Running it as a service for people outside your own team or organization, even at no charge, needs the licensor's written consent first ([license](#license)). To close sign-ups again, take the setting out and deploy. Accounts that exist keep working, and so does a sign-up that was waiting for its code: delete accounts that are still *Unconfirmed* in the Cognito console if you don't want them.

### Use your own domain

Any domain or subdomain works, such as `stephen.example.com`, if its DNS is a public hosted zone on Route 53 in the same AWS account. Set it in `infra/.env`, for example `STEPHEN_DOMAIN=stephen.example.com`, and run `bun run deploy`. The script finds the zone, creates a certificate (in us-east-1, where CloudFront needs it, as the small stack `Stephen-<region>-Cert`), and adds the DNS records.

- You can add it on day one or later. If you add, change or remove it later, **passkeys stop working**, because they are tied to the address. Sign in with your password and add a new one in Security.
- The CloudFront address keeps answering, so agents already connected to it carry on.
- The name must not already have an A or AAAA record in the zone.
- To go back, set it to `none` and deploy. If you just leave it out, the script stops rather than take your address away.

### Choose the database size

Set `STEPHEN_DB_SIZE` in `infra/.env` and run `bun run deploy`.

| Size | Scales up to | Pauses after |
|---|---|---|
| `nano` | 1 ACU (about 2 GB of memory) | 5 minutes idle |
| `small` | 2 ACUs (about 4 GB) | 15 minutes idle |
| `large` (default) | 4 ACUs (about 8 GB) | 30 minutes idle |

All three cost nothing for compute while paused. `nano` is the least Aurora allows. It bills the shortest tail after each visit, but you see "Waking Stephen" more often, and big imports and exports run slower.

You can change size at any time, up or down. The same cluster is updated in place, with its data and address; if it was paused, the change wakes it. If you leave the setting out, the next deploy goes back to `large`. Expect the database to restart once: it did when we went from `large` to `nano`. A misspelled setting in `infra/.env` stops the deploy.

How many people each size carries is in [the load test](docs/load-test.md), and how quick the app is on `nano` in [How fast Stephen is](docs/speed.md).

### Update

[CHANGELOG.md](CHANGELOG.md) says what is new in each version, also on [the website](https://stephen.cloud/releases/). `GET /api/health` and the bottom of Settings show the version you run.

```bash
git pull
cd infra && bun install && bun run deploy
```

`bun run diff` compares the last build with what is deployed. Database migrations run as part of the deploy, before the new code goes live. Don't call `cdk deploy` directly: it ships whatever was built last. The deploy script also looks up the name and admin user of the live database and builds with those, because CloudFormation would replace a database whose name changed.

Installed before the product was called Stephen? Your stack is named `Pivot`, and a stack can't be renamed: set `STEPHEN_STACK=Pivot` in `infra/.env` to keep updating it. Without that, `bun run deploy` stops rather than start an empty one beside it.

Installed when there were two stages, `Pivot-dev` and `Pivot-prod`? Set `STEPHEN_STACK=Pivot-prod` (or `Pivot-dev`) in `infra/.env` to keep updating that stack in place, and rename `PIVOT_DOMAIN_PROD` or `PIVOT_DOMAIN_DEV` to `STEPHEN_DOMAIN`. To move to a new stack instead, set `STEPHEN_STACK=Stephen`, deploy, and restore the old stack's [export](#commands) into it before you invite yourself.

### Try a change on a copy

```bash
bun run deploy:test
```

This deploys `Stephen-test`: the same app with its own empty database and logins, on a CloudFront address, whatever domain your real one has. Prefix other commands with the name, such as `STEPHEN_STACK=Stephen-test bun run ops invite you@example.com` to get in. It is protected like the real one, so [remove it](#remove-it) the same way when you're done.

### What it costs

About $1 a month when idle (storage and two secrets), plus roughly $0.09 for each hour the database is awake, depending on the region. Under load it scales up and an hour costs more, up to the limit of [its size](#choose-the-database-size); a smaller size also pauses sooner. Your own domain adds the Route 53 zone ($0.50 a month) if you don't already have one. For peace of mind, set an [AWS budget alert](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-create.html).

### If something goes wrong

| You see | Do this |
|---|---|
| `cargo-lambda not found`, or a missing Rust target | Install what the message names (step 1) |
| `Has the environment been bootstrapped?` | `bun run bootstrap`, with the same `STEPHEN_REGION` |
| `No public Route 53 zone for ...` | The zone is in another account, or the domain's DNS is hosted elsewhere |
| The certificate stack waits for more than a few minutes | The domain's registrar doesn't point at the zone's name servers. Fix that and it finishes by itself |
| "Waking Stephen" | Normal after a quiet spell; about 15 seconds |

### Remove it

Take a last export first if you want the data (`bun run ops export`, then copy it from the backup bucket). The database refuses to be deleted until you say so:

```bash
stack=Stephen region=us-east-1    # your stack and your STEPHEN_REGION
cluster=$(aws cloudformation describe-stacks --region $region --stack-name $stack \
  --query "Stacks[0].Outputs[?contains(OutputKey,'ClusterArn')].OutputValue" --output text)
aws rds modify-db-cluster --region $region --db-cluster-identifier "${cluster##*:}" --no-deletion-protection --apply-immediately
aws cloudformation update-termination-protection --region $region --stack-name $stack --no-enable-termination-protection
aws cloudformation delete-stack --region $region --stack-name $stack
```

On purpose, this leaves a final database snapshot, the backup bucket, the user pool, the site bucket, the logs and the key that sealed Jira tokens. If the app had its own domain, delete its small certificate stack too (`Stephen-<region>-Cert`, in us-east-1). Delete them by hand when you're sure.

## Workspaces and tenancy

Stephen is multitenant. Every account gets a workspace of its own on its first call, and there is no way to join someone else's. An account comes from an invitation or, with [`STEPHEN_SIGNUPS=open`](#4-create-your-account), from signing up with an email address that its owner can verify. What keeps workspaces apart:

- **The workspace comes from who is calling**, never from the request: the Cognito `sub` in the ID token for the app, the token's own row for MCP (`pvt_…`, or `pvto_…` from OAuth sign-in, stored as a SHA-256). An OAuth connection is written into the workspace of whoever pressed Allow; nothing the client sends names one.
- **Postgres enforces it.** Every tenant table has row-level security on its workspace. Requests and import jobs run as the role `pivot_app`, with the workspace set for one transaction; with none set, they see nothing.
- **The history can only grow.** The `changes` table has the same policy, and `pivot_app` may add and read rows but not change or delete them.
- **References can't cross.** Every foreign key between tenant tables includes `workspace_id`.
- **The owner role, which bypasses those policies, is used in a short list of places**: finding the workspace for a sign-in, token or OAuth code, creating or [releasing](#commands) one, migrations, backups and the demo reset (off unless `ALLOW_DEMO_RESET` is set). A test fails if that list grows.
- **Jira tokens and GitHub keys** are sealed with the workspace id, so one copied to another workspace doesn't open. Each workspace has a GitHub App of its own, and a webhook has to be signed with that app's secret. Import queue messages name a workspace and a job, and a job only runs in its own.

`services/db/tests/tenancy.rs` checks the live schema and every table, so a new table without a policy fails the build. `services/api/src/tests/tenancy.rs` has one workspace attack another through every REST route that takes an id and every MCP tool.

Shared, not separate: the API's rate limit, the two import slots, the database's capacity, and the AWS bill. Every text field has a length cap and requests stop at 512 KB. A stack with `STEPHEN_PLAN=free` adds quotas per workspace and a limit on each agent token's calls ([limits](docs/design/accounts.md#limits)). Cognito's own mail sender allows about 50 emails a day for the whole deployment. Backups hold every workspace, and whoever runs the AWS account can read them all. What forbids selling hosted Stephen is the [license](#license).

## Layout

| Path | What |
|---|---|
| `services/api` | Rust API Lambda (axum on `lambda_http`), modular monolith: REST for the app (`/api/*`: projects, tracks, milestones, places, artifacts, tasks, Today, home, tokens) and the MCP server (`/mcp`) with its OAuth endpoints (`/oauth/*`, `/.well-known/*`) |
| `services/db` | Data layer: Aurora via the RDS Data API, SQL migrations, demo seed, row-level security by workspace |
| `services/ops` | Rust ops Lambda: runs migrations (each stack update, via a CDK Trigger), nightly JSON export and restore |
| `services/worker` | Rust SQS worker for domain events (partial batch failures, DLQ). Nothing publishes events yet |
| `services/push` | Web Push: encrypts a notification for one browser and posts it to that browser's push service; reaches no other host |
| `services/github` | Read-only GitHub client: pull requests and checks, a fixed list of requests to `api.github.com`, app sign-in, webhook signatures ([how](docs/design/github.md)) |
| `services/jira` | Read-only Jira Cloud client: GET-only transport, endpoint allowlist, ADF to Markdown, mapping rules, token sealing |
| `services/trackers` | Read-only GitHub and Linear issue client for the one-time import: four fixed requests, mapping to tasks |
| `services/importer` | Jira import jobs (shared with the API) and the importer Lambda (SQS, resumable steps) |
| `services/live` | Live updates (shared with the API and the importer) and the Lambda that lets a browser onto the WebSocket |
| `cli` | `stephen`, a one-file command line for CI and agents without MCP ([how](docs/agents.md#the-command-line)) |
| `infra` | AWS CDK (TypeScript): one stack, `Stephen` (`Pivot` if it was made [under the first name](docs/design.md#names)) |
| `website` | The public website, [stephen.cloud](https://stephen.cloud): home page, docs, skills, blog, release notes. Static Astro, no sign-in, its own stack (`PivotWebsite`) |
| `docs` | The docs, written once as Markdown and published by `website`, plus the technical design, [`design.md`](docs/design.md) |
| `blog` | Blog posts, as Markdown, published by `website` |
| `skills` | Agent skills, published by `website` |
| `CHANGELOG.md`, `VERSION`, `scripts` | Release notes (published by `website`), the current version, and the script that writes both ([how](docs/design/releases.md)) |
| `web` | SolidJS 2 SPA (Vite, Amplify Auth): sign-in, MFA, passkeys, and Stephen (Home, projects, board, Ideas, Shelf, task panel, command bar, agent tokens) on the API, or offline on IndexedDB |

## What the stack holds

- CloudFront + private S3 (OAC) for the SPA; `/api/*` proxied to the HTTP API (same origin, no CORS)
- API Gateway HTTP API, throttled, to the API Lambda (arm64, `provided.al2023`). `GET /api/health` is public; `/mcp`, `/oauth/*`, `/.well-known/*` and `/hooks/*` (GitHub's signed webhooks) are checked by the Lambda; the rest of `/api` needs a Cognito ID token (JWT authorizer)
- Aurora Serverless v2 PostgreSQL 17 (pgvector), 0 ACU minimum, up to 4 ACUs with auto-pause after 30 min (less with [a smaller size](#choose-the-database-size)), Data API only: Lambdas stay out of the VPC (isolated subnets, no NAT). First request after a pause gets a 503 for ~15 s; the SPA shows "Waking Stephen" and retries, and `/mcp` and token requests wait it out
- Row-level security: request traffic runs as role `pivot_app` with `app.ws` set per transaction. An account's first API call creates its workspace, empty until the person adds a project or asks for the demo ones
- EventBridge bus `pivot`; rule `source: pivot.*` to an SQS work queue + DLQ, drained by the worker. In place for later: nothing publishes to it yet
- Cognito user pool (Essentials plan, free to 10k MAU): accounts by invitation, or by email sign-up with `STEPHEN_SIGNUPS=open`; password or passkey sign-in, optional TOTP MFA. Passkey relying party is the app's own domain, or the CloudFront one without it. The SPA reads pool ids from `/config.json`, written by CDK
- Live updates: a WebSocket API. After each write (app, MCP or import) the server sends that workspace's open tabs a version number, no data, and they fetch the change through `/api`. A tab connects with a one-time, 60-second ticket from `POST /api/live`. Tickets, connections and versions are in one on-demand DynamoDB table, so an open tab doesn't keep Aurora awake. A tab hidden for a minute disconnects and catches up when it is back. In the app a new task lands with a splash and a moved one whooshes to its new place (`web/src/app/motion.ts`), after the page scrolls there if it was out of sight (a plain highlight when the device asks for reduced motion)
- GitHub: nothing of its own. The API reads it when someone is there, and webhooks go through the live-updates table, so they don't wake Aurora
- Jira importer: its own SQS queue (+ DLQ) feeding the importer Lambda (5 min, 2 at a time); a Secrets Manager secret holds the key that seals Jira API tokens and GitHub app keys
- Logs with fixed retention; no NAT, RDS Proxy, KMS keys, or provisioned concurrency. Idle cost: Aurora storage plus two Secrets Manager secrets (~$0.80/month)
- Stephen data: Aurora keeps 35 days of automated backups (point-in-time restore), has deletion protection, and leaves a final snapshot if the cluster is ever deleted or replaced. A nightly export (19:00 UTC) writes every table as JSON to a versioned backup bucket that is retained when the stack is deleted (exports kept 365 days)
- Termination protection on the stack and deletion protection on Cognito; the user pool, site bucket, logs and sealing key are retained if the stack is deleted

## Commands

For working on Stephen. The tools are the ones in [Deploy to AWS](#1-get-ready); `bun run preflight` in `infra` names what is missing.

```bash
cd services && cargo test        # DB tests skip unless PIVOT_TEST_PG points at Postgres 17+ with pgvector
cd infra && bun install && bun run test
cd infra && bun run build:lambdas && bun run build:web && bun run synth
cd web && bun run dev                                 # prototype, no sign-in, data in IndexedDB
cd web && bun run seed:export                         # after editing src/data/seed.ts (the server seed is generated from it)
cd web && cp .env.example .env.local && bun run dev   # with sign-in: fill in pool ids from the stack's outputs
cd infra && bun run diff
```

Ship with `bun run deploy` ([Deploy to AWS](#deploy-to-aws)). The website ships on its own with `bun run deploy:website` ([website](website/README.md)). Account-global names (CloudFront OAC and Functions) carry the stack name and region, so one stack can live in several regions of one account.

Database ops (from `infra`). Migrations also run on every stack update.

```bash
bun run ops migrate                       # apply pending migrations
```

Backups (from `infra`). Restore replaces all data in one transaction, after saving the current data under `pre-restore/`; it asks you to type the stack's name (`stephen`) first. The export must come from the same or an older schema (later migrations that only add tables or defaulted columns are fine).

```bash
bun run ops export                                                     # export now (also runs nightly)
aws s3 ls s3://<BackupBucketName>/exports/ --recursive                     # bucket name is a stack output
bun run ops restore exports/2026/12/21/pivot-20261221T190000Z.json
bun run ops restore ./pivot-20261221T190000Z.json                       # a local file is uploaded first
```

A fresh stack has a fresh user pool, so everyone needs a new account ([invite them](#4-create-your-account)) and Stephen can't tell that they are the same people. After restoring into one, and before anyone signs in, release the workspaces: the next sign-in with the same verified email takes its workspace over. An email alone is never enough, because an address can change hands. Agent tokens from before the restore keep working.

```bash
bun run ops release you@example.com     # one owner
bun run ops release all                 # every owner
```

For a lost cluster, restore Aurora from its automated backups or final snapshot instead (console or `aws rds restore-db-cluster-to-point-in-time`), or deploy a fresh stack and restore the latest export into it.

## Import from Jira (read-only)

**Stephen never changes anything in Jira.** This is enforced in code, not just promised:

- Only `services/jira`, `services/push` (notifications, which can reach browsers' push services and nothing else), `services/github` (which can reach `api.github.com` and nothing else) and `services/trackers` (which can only read from GitHub and Linear) are allowed an HTTP client, and the Jira transport (`src/http.rs`) has a single call: `GET`. No other verb, no request body, no redirects.
- Every request is a `ReadRequest`, which can only be built for this allowlist of read endpoints: `/rest/api/3/myself`, `/field`, `/project/search`, `/project/{key}`, `/search/jql` (the GET form, paged by `nextPageToken`; no POST needed), `/issue/{id}/comment`, `/rest/agile/1.0/board`, `/board/{id}/sprint`.
- `services/jira/tests/read_only.rs` fails if any other source file uses an HTTP client, if the notification transport could reach another host, if the Jira transport gains another verb, or if the `Transport` trait gains another operation. The import tests also assert every request they made was an allowlisted read.

Connect with a Jira Cloud site (`https://<name>.atlassian.net` only), an account email and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens). An API token carries that account's own permissions (Jira has no read-only token scopes for basic auth), so **use a read-only account** that can only browse the projects you import. With OAuth 2.0 (3LO, a follow-up) the scopes would be `read:jira-work` and `read:jira-user` (plus `read:board-scope:jira-software`, `read:sprint:jira-software` for sprints). The token is sealed with AES-256-GCM (workspace id as associated data) under a key from Secrets Manager; the database only holds ciphertext. Disconnect deletes it.

Flow (**Import → Jira**, or `g j`): connect, pick projects, **preview (dry run, the default)**, then import. The importer reads in pages, saves its cursor with each page, re-queues itself before the Lambda times out, and waits out `429 Retry-After` (re-queuing with an SQS delay when long). Imported rows get deterministic ids (UUID v5 of workspace, site and Jira id), so re-running updates and never duplicates; a failed job resumes from its last page.

Mapping. The import first lands Jira's hierarchy, then converts it to Stephen's model (migration `0005_pivot.sql`, `pivot_convert`):

| Jira | Stephen |
|---|---|
| Epic | **project** (stage Building; Retired if done). The epic's description and comments become the brief. Its tasks move in with it. Jira keys stay as they were, unless you tick *Give tasks their project's key* (old keys still resolve) |
| Story with children | **track** in that project; its sub-tasks become its tasks |
| Story without children, Task, any other standard type | task (Jira type kept on the issue) |
| Bug, or a sub-task named bug | bug |
| Summary prefix `1.4:` | milestone `1.4` |
| "(Later)" in the summary, or label `later` | status Later |
| Status category To Do / In Progress / Done | Ready / Doing (Verify if the name says "review") / Done; "won't do", "cancelled", "duplicate" → Dropped |
| Priority Highest/Blocker/Critical, High/Major, Medium, Low/Minor, Lowest/Trivial | highest, high, medium, low, lowest |
| Assignee, reporter, comment author | member with the same email, else a placeholder member |
| Description and comments (ADF) | Markdown; comments keep author and time |
| Labels, issue links | same; "blocks" links show on the task |
| Story points, sprints | kept in the database, not shown |
| Attachments | not imported; counted, and each issue links back to Jira |
| Key `DIN-7` | `DIN-7` (`DINJ-7` if `DIN` is taken); Jira key and URL kept on the issue |

Re-importing keeps converted epics and stories converted, and new children of a converted epic or story land in its project or track. Two projects that should be one: the *Project* tab → Merge (or the `merge_projects` tool).

Tests use hand-written fixtures in the documented response shapes (`services/jira/fixtures`); CI never calls Jira. CSV import is a follow-up.

## Import from GitHub and Linear (read-only)

**Import → GitHub** takes a repository (and a [token](https://github.com/settings/personal-access-tokens/new) with *Issues: read* if it's private). **Import → Linear** takes a [personal API key](https://linear.app/settings/account/security) and a team. Each becomes a project. The token goes with each request and is never stored. Importing again adds new issues only: a task that is already in Stephen stays as it is, and nothing comes in twice.

`services/trackers` can send four requests: two `GET`s to `api.github.com`, and two fixed GraphQL queries to `api.linear.app`. `services/trackers/tests/read_only.rs` fails if it gains another address, verb or query, or a mutation.

| GitHub | Linear | Stephen |
|---|---|---|
| Repository | Team | project (stage Building). A Linear project takes the team's key if it's free |
| Issue `#12` | `ENG-12` | `APP-12`, `ENG-12`; the next free number if a task made in Stephen has that one. Each task links back |
| Title, description, labels | same | same; the first 20 labels. The label `bug`, or GitHub's type Bug, makes a bug |
| Open, by an owner, member or collaborator | Unstarted | Ready |
| Open, by anyone else | Triage, Backlog | Later |
| | Started | Doing |
| Closed | Completed | Done (only with *Closed issues too*) |
| Closed as not planned or duplicate | Canceled, Duplicate | Dropped (the same) |
| | Urgent, High, Medium or none, Low | highest, high, medium, low |
| Comments, people, milestones, sub-issues, attachments, pull requests | same | not imported |

## License

[O'Saasy, with an additional term](LICENSE): free, with the source on GitHub. Use it, change it, share it and run it for yourself or your own team or organization. You may not host it as a service for others, free or paid, without the licensor's prior written consent. That includes a service you offer at no charge or at your own cost. That limit means it is source-available rather than open source as the OSI defines it.
