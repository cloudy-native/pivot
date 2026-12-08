# Relay

AI-first minimal work tracker on serverless AWS. Idle cost is ~$0: everything bills per request.

## Layout

| Path | What |
|---|---|
| `services/api` | Rust API Lambda (axum on `lambda_http`), modular monolith: issues, comments, snapshot, your preferences (`PATCH /api/me`), demo reset |
| `services/db` | Data layer: Aurora via the RDS Data API, SQL migrations, demo seed, row-level security by workspace |
| `services/ops` | Rust ops Lambda: runs migrations (each stack update, via a CDK Trigger) and resets demo data |
| `services/worker` | Rust SQS worker for domain events (partial batch failures, DLQ) |
| `services/jira` | Read-only Jira Cloud client: GET-only transport, endpoint allowlist, ADF to Markdown, mapping rules, token sealing |
| `services/importer` | Jira import jobs (shared with the API) and the importer Lambda (SQS, resumable steps) |
| `infra` | AWS CDK (TypeScript): one `Relay-<stage>` stack per stage, `dev` and `prod` |
| `web` | SolidJS 2 SPA (Vite, Amplify Auth): sign-in, MFA, passkeys, and LucidRelay (backlog, board, command bar, fake AI) on the API, or offline on IndexedDB |

## Per stage (`Relay-dev`, `Relay-prod`)

- CloudFront + private S3 (OAC) for the SPA; `/api/*` proxied to the HTTP API (same origin, no CORS)
- API Gateway HTTP API, throttled, to the API Lambda (arm64, `provided.al2023`). `GET /api/health` is public; the rest of `/api` needs a Cognito ID token (JWT authorizer)
- Aurora Serverless v2 PostgreSQL 17 (pgvector), 0 ACU minimum with auto-pause (dev 5 min, prod 30 min), Data API only: Lambdas stay out of the VPC (isolated subnets, no NAT). First request after a pause gets a 503 for ~15 s; the SPA shows "Waking the database" and retries
- Row-level security: request traffic runs as role `relay_app` with `app.ws` set per transaction. A user's first API call creates their personal workspace and seeds the demo project
- EventBridge bus `relay-<stage>`; rule `source: relay.*` to an SQS work queue + DLQ, drained by the worker
- Cognito user pool (Essentials plan, free to 10k MAU): email sign-up, password or passkey sign-in, optional TOTP MFA. Passkey relying party is the CloudFront domain. The SPA reads pool ids from `/config.json`, written by CDK
- Jira importer: its own SQS queue (+ DLQ) feeding the importer Lambda (5 min, 2 at a time); a Secrets Manager secret holds the key that seals Jira API tokens
- Logs with fixed retention; no NAT, RDS Proxy, KMS keys, or provisioned concurrency. Idle cost: Aurora storage plus two Secrets Manager secrets (~$0.80/month)
- prod: termination protection, bucket and logs retained, DB deletion protection and final snapshot, demo reset disabled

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
cd web && cp .env.example .env.local && bun run dev   # with sign-in: fill in pool ids from Relay-dev outputs
cd infra && bun run diff:dev
```

Ship to a stage with `bun run deploy:dev` / `deploy:prod` from `infra`. First time per account/region: `bunx cdk bootstrap`. Region is `RELAY_REGION` (default us-east-1); account-global names (CloudFront OAC and Functions) carry stage and region, so one stage can live in several regions of one account.

Database ops (from `infra`, same `RELAY_REGION`). Migrations also run on every stack update.

```bash
bun run migrate:dev                       # apply pending migrations
bun run reset:dev -- you@example.com      # wipe + reseed one user's workspace (dev only)
bun run reset:dev                         # every workspace on dev
```

Signed in, the app's "Reset demo data" does the same for your own workspace (`POST /api/admin/reset`, dev only).

## Import from Jira (read-only)

**Relay never changes anything in Jira.** This is enforced in code, not just promised:

- `services/jira` is the only crate allowed an HTTP client, and its transport (`src/http.rs`) has a single call: `GET`. No other verb, no request body, no redirects.
- Every request is a `ReadRequest`, which can only be built for this allowlist of read endpoints: `/rest/api/3/myself`, `/field`, `/project/search`, `/project/{key}`, `/search/jql` (the GET form, paged by `nextPageToken`; no POST needed), `/issue/{id}/comment`, `/rest/agile/1.0/board`, `/board/{id}/sprint`.
- `services/jira/tests/read_only.rs` fails if any source file uses an HTTP client outside that transport, if the transport gains another verb, or if the `Transport` trait gains another operation. The import tests also assert every request they made was an allowlisted read.

Connect with a Jira Cloud site (`https://<name>.atlassian.net` only), an account email and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens). An API token carries that account's own permissions (Jira has no read-only token scopes for basic auth), so **use a read-only account** that can only browse the projects you import. With OAuth 2.0 (3LO, a follow-up) the scopes would be `read:jira-work` and `read:jira-user` (plus `read:board-scope:jira-software`, `read:sprint:jira-software` for sprints). The token is sealed with AES-256-GCM (workspace id as associated data) under a key from Secrets Manager; the database only holds ciphertext. Disconnect deletes it.

Flow (⌘K "Import from Jira", or `g i`): connect, pick projects, **preview (dry run, the default)**, then import. The importer reads in pages, saves its cursor with each page, re-queues itself before the Lambda times out, and waits out `429 Retry-After` (re-queuing with an SQS delay when long). Imported rows get deterministic ids (UUID v5 of workspace, site and Jira id), so re-running updates and never duplicates; a failed job resumes from its last page.

Mapping:

| Jira | Relay |
|---|---|
| Epic (and Premium levels above) | epic |
| Story, Task, any other standard type | story (keeps its epic and sub-tasks; Jira type kept on the issue) |
| Bug | bug |
| Sub-task | task (bug if the type name says bug), under its parent |
| Parent Relay can't hold (bug under epic, sub-task of a bug, parent in a project not imported) | dropped: orphan, listed in the report |
| Status category To Do / In Progress / Done | todo / in_progress (in_review if the name says "review") / done |
| Priority Highest/Blocker/Critical, High/Major, Medium, Low/Minor, Lowest/Trivial | highest, high, medium, low, lowest |
| Assignee, reporter, comment author | member with the same email, else a placeholder member |
| Description and comments (ADF) | Markdown; comments keep author and time |
| Labels, story points, sprints (board sprints too), issue links | same; links in `issue_links` |
| Attachments | not imported; counted, and each issue links back to Jira |
| Key `DIN-7` | Relay `DIN-7` (Relay key `DINJ` etc. if `DIN` is taken); Jira key and URL kept on the issue |

Tests use hand-written fixtures in the documented response shapes (`services/jira/fixtures`); CI never calls Jira. CSV import is a follow-up.
