# Pivot

A tracker for one person's AI-agent projects, with MCP front and center. New here? Read the docs at [pivot.dinsor.org](https://pivot.dinsor.org/docs/), or here: [using Pivot](docs/guide.md), [installing it](docs/install.md), [connecting an agent](docs/agents.md).

![Home: standup, Today, Needs you and projects](docs/images/home-light.webp)

Serverless AWS; idle cost is ~$0: everything bills per request.

(The repo and crates keep the old name, Relay. The app's CDK stacks are `Pivot-<stage>`; the old `Relay-*` stacks can be destroyed once Pivot is up.)

## The model

- **Project**, with a lifecycle stage: Spark (idea) → Exploring → Building → Shipped, plus Paused (wake date or condition), Abandoned (with the reason, so it's revivable) and Retired. Each has a **brief** and **rules** that every agent session reads first, and its own **idle window** (default 14 days): Home and the agent's daily standup flag a live project idle past it and recommend pause, abandon or retire.
- **Track**: an optional line of work inside a project (Plugin, Website, Launch media). **Milestone**: a named target with a date.
- **Task** or **bug**: Later → Ready → Doing → Needs you (with *where*: "Windows laptop") → Verify → Done, or Dropped (with a reason or the task that supersedes it). **Done when** checks take evidence; closing without it asks first (the app) or returns a warning (MCP), unless the project mutes check warnings.
- **Places**: where a project's work lives (local folder per device, git remote, iCloud/OneDrive folder, S3, live site), each with a description. Agents check in by git remote, then by path.
- **Artifacts**: outputs worth finding again (builds, docs, videos, sites), tied to a task, milestone and session, with status and expiry.
- **Sessions** and the **work log**: each agent session, what it did, on which device and branch, and what it cost. **Today**: a must/stretch plan; unfinished items carry over.

## Connect an agent (MCP)

Settings → Connect an agent creates a personal access token (`pvt_…`, read-only or read-write) and shows the client config. The server is Streamable HTTP at `https://<your stage>/mcp` (CloudFront proxies it to the API Lambda; the Lambda checks the token, no Cognito):

```sh
claude mcp add --transport http pivot https://<your stage>/mcp --header "Authorization: Bearer pvt_..."
```

Tools: `checkin` (find the project by repo, start a session, get brief, rules, places and what's next), `whats_next`, `capture`, `get`, `start`, `log`, `link`, `needs_you`, `verify`, `done`, `drop`, `update`, `block`, `plan_day`, `project_stage`, `project_update`, `track_add`, `milestone_add`, `search`, `place_add`, `where`, `artifact`, `projects`, `standup`, `merge_projects`, `wrap_up`, and clean-up tools marked destructive: `delete_task`, `delete_project` (spark, abandoned or retired only; both need the key typed back), `unlink`, `place_remove`, `artifact_remove`. Tasks from paused, abandoned and retired projects stay out of Needs you, Verify and Today. Resources: `pivot://today`, `pivot://needs-you`, `pivot://project/{key}/brief|rules|places`. Prompts: `standup`, `plan-my-day`, `wrap-up`, `triage-ideas`, `revive-project`. Read-only tokens see only the read tools.

## Layout

| Path | What |
|---|---|
| `services/api` | Rust API Lambda (axum on `lambda_http`), modular monolith: REST for the app (`/api/*`: projects, tracks, milestones, places, artifacts, tasks, Today, home, tokens) and the MCP server (`/mcp`) |
| `services/db` | Data layer: Aurora via the RDS Data API, SQL migrations, demo seed, row-level security by workspace |
| `services/ops` | Rust ops Lambda: runs migrations (each stack update, via a CDK Trigger), nightly JSON export and restore, and resets demo data |
| `services/worker` | Rust SQS worker for domain events (partial batch failures, DLQ) |
| `services/jira` | Read-only Jira Cloud client: GET-only transport, endpoint allowlist, ADF to Markdown, mapping rules, token sealing |
| `services/importer` | Jira import jobs (shared with the API) and the importer Lambda (SQS, resumable steps) |
| `infra` | AWS CDK (TypeScript): one `Pivot-<stage>` stack per stage, `dev` and `prod` |
| `website` | The public website, [pivot.dinsor.org](https://pivot.dinsor.org): home page, docs, skills. Static Astro, no sign-in, its own stack (`PivotWebsite`) |
| `docs` | The docs, written once as Markdown and published by `website` |
| `skills` | Agent skills, published by `website` |
| `web` | SolidJS 2 SPA (Vite, Amplify Auth): sign-in, MFA, passkeys, and Pivot (Home, projects, board, Ideas, Shelf, task panel, command bar, agent tokens) on the API, or offline on IndexedDB |

## Per stage (`Pivot-dev`, `Pivot-prod`)

- CloudFront + private S3 (OAC) for the SPA; `/api/*` proxied to the HTTP API (same origin, no CORS)
- API Gateway HTTP API, throttled, to the API Lambda (arm64, `provided.al2023`). `GET /api/health` is public; the rest of `/api` needs a Cognito ID token (JWT authorizer)
- Aurora Serverless v2 PostgreSQL 17 (pgvector), 0 ACU minimum with auto-pause (dev 5 min, prod 30 min), Data API only: Lambdas stay out of the VPC (isolated subnets, no NAT). First request after a pause gets a 503 for ~15 s; the SPA shows "Waking the database" and retries
- Row-level security: request traffic runs as role `relay_app` with `app.ws` set per transaction. A user's first API call creates their personal workspace and seeds the demo project
- EventBridge bus `pivot-<stage>`; rule `source: relay.*` to an SQS work queue + DLQ, drained by the worker
- Cognito user pool (Essentials plan, free to 10k MAU): email sign-up, password or passkey sign-in, optional TOTP MFA. Passkey relying party is the CloudFront domain. The SPA reads pool ids from `/config.json`, written by CDK
- Jira importer: its own SQS queue (+ DLQ) feeding the importer Lambda (5 min, 2 at a time); a Secrets Manager secret holds the key that seals Jira API tokens
- Logs with fixed retention; no NAT, RDS Proxy, KMS keys, or provisioned concurrency. Idle cost: Aurora storage plus two Secrets Manager secrets (~$0.80/month)
- Pivot data, every stage: Aurora keeps 35 days of automated backups (point-in-time restore), has deletion protection, and leaves a final snapshot if the cluster is ever deleted or replaced. A nightly export (19:00 UTC) writes every table as JSON to a versioned backup bucket that is retained when the stack is deleted (exports kept 90 days on dev, 365 on prod)
- prod: termination protection, site bucket and logs retained, Cognito deletion protection, demo reset disabled

## Commands

Needs Rust, [Bun](https://bun.sh) (`.bun-version`), and [cargo-lambda](https://www.cargo-lambda.info/) (brings zig for the arm64 cross-compile):

```bash
brew tap cargo-lambda/cargo-lambda && brew install cargo-lambda   # or: uv tool install cargo-lambda
rustup target add aarch64-unknown-linux-gnu
```

`bun run build:lambdas` checks these first and names what is missing (`bun run preflight` runs just the check).

```bash
cd services && cargo test        # DB tests skip unless RELAY_TEST_PG points at Postgres 17+ with pgvector
cd infra && bun install && bun run test
cd infra && bun run build:lambdas && bun run build:web && bun run synth
cd web && bun run dev                                 # prototype, no sign-in, data in IndexedDB
cd web && bun run seed:export                         # after editing src/data/seed.ts (the server seed is generated from it)
cd web && cp .env.example .env.local && bun run dev   # with sign-in: fill in pool ids from Pivot-dev outputs
cd infra && bun run diff:dev
```

Ship to a stage with `bun run deploy:dev` / `deploy:prod` from `infra`. The website ships on its own with `bun run deploy:website` ([website](website/README.md)). First time per account/region: `bunx cdk bootstrap`. Region is `RELAY_REGION` (default us-east-1); account-global names (CloudFront OAC and Functions) carry stage and region, so one stage can live in several regions of one account.

Database ops (from `infra`, same `RELAY_REGION`). Migrations also run on every stack update.

```bash
bun run migrate:dev                       # apply pending migrations
bun run reset:dev -- you@example.com      # wipe + reseed one user's workspace (dev only)
bun run reset:dev                         # every workspace on dev
```

Signed in, the app's "Reset demo data" does the same for your own workspace (`POST /api/admin/reset`, dev only).

Backups (from `infra`). Restore replaces all data on the stage in one transaction, after saving the current data under `pre-restore/`; it asks you to type `pivot-<stage>` first. The export must come from the same or an older schema (later migrations that only add tables or defaulted columns are fine).

```bash
bun run export:dev                                                        # export now (also runs nightly)
aws s3 ls s3://<BackupBucketName>/exports/ --recursive                     # bucket name is a Pivot-<stage> output
scripts/ops.sh dev restore exports/2026/12/21/pivot-dev-20261221T190000Z.json
scripts/ops.sh dev restore ./pivot-dev-20261221T190000Z.json               # a local file is uploaded first
```

For a lost cluster, restore Aurora from its automated backups or final snapshot instead (console or `aws rds restore-db-cluster-to-point-in-time`), or deploy a fresh stack and restore the latest export into it.

## Import from Jira (read-only)

**Pivot never changes anything in Jira.** This is enforced in code, not just promised:

- `services/jira` is the only crate allowed an HTTP client, and its transport (`src/http.rs`) has a single call: `GET`. No other verb, no request body, no redirects.
- Every request is a `ReadRequest`, which can only be built for this allowlist of read endpoints: `/rest/api/3/myself`, `/field`, `/project/search`, `/project/{key}`, `/search/jql` (the GET form, paged by `nextPageToken`; no POST needed), `/issue/{id}/comment`, `/rest/agile/1.0/board`, `/board/{id}/sprint`.
- `services/jira/tests/read_only.rs` fails if any source file uses an HTTP client outside that transport, if the transport gains another verb, or if the `Transport` trait gains another operation. The import tests also assert every request they made was an allowlisted read.

Connect with a Jira Cloud site (`https://<name>.atlassian.net` only), an account email and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens). An API token carries that account's own permissions (Jira has no read-only token scopes for basic auth), so **use a read-only account** that can only browse the projects you import. With OAuth 2.0 (3LO, a follow-up) the scopes would be `read:jira-work` and `read:jira-user` (plus `read:board-scope:jira-software`, `read:sprint:jira-software` for sprints). The token is sealed with AES-256-GCM (workspace id as associated data) under a key from Secrets Manager; the database only holds ciphertext. Disconnect deletes it.

Flow (⌘K "Import from Jira", or `g j`): connect, pick projects, **preview (dry run, the default)**, then import. The importer reads in pages, saves its cursor with each page, re-queues itself before the Lambda times out, and waits out `429 Retry-After` (re-queuing with an SQS delay when long). Imported rows get deterministic ids (UUID v5 of workspace, site and Jira id), so re-running updates and never duplicates; a failed job resumes from its last page.

Mapping. The import first lands Jira's hierarchy, then converts it to Pivot's model (migration `0005_pivot.sql`, `pivot_convert`):

| Jira | Pivot |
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

## License

[MIT](LICENSE)
