# Relay

AI-first minimal work tracker on serverless AWS. Idle cost is ~$0: everything bills per request.

## Layout

| Path | What |
|---|---|
| `services/api` | Rust API Lambda (axum on `lambda_http`), modular monolith: issues, comments, snapshot, demo reset |
| `services/db` | Data layer: Aurora via the RDS Data API, SQL migrations, demo seed, row-level security by workspace |
| `services/ops` | Rust ops Lambda: runs migrations (each stack update, via a CDK Trigger) and resets demo data |
| `services/worker` | Rust SQS worker for domain events (partial batch failures, DLQ) |
| `infra` | AWS CDK (TypeScript): one `Relay-<stage>` stack per stage, `dev` and `prod` |
| `web` | SolidJS 2 SPA (Vite, Amplify Auth): sign-in, MFA, passkeys, and LucidRelay (backlog, board, command bar, fake AI) on the API, or offline on IndexedDB |

## Per stage (`Relay-dev`, `Relay-prod`)

- CloudFront + private S3 (OAC) for the SPA; `/api/*` proxied to the HTTP API (same origin, no CORS)
- API Gateway HTTP API, throttled, to the API Lambda (arm64, `provided.al2023`). `GET /api/health` is public; the rest of `/api` needs a Cognito ID token (JWT authorizer)
- Aurora Serverless v2 PostgreSQL 17 (pgvector), 0 ACU minimum with auto-pause (dev 5 min, prod 30 min), Data API only: Lambdas stay out of the VPC (isolated subnets, no NAT). First request after a pause gets a 503 for ~15 s; the SPA shows "Waking the database" and retries
- Row-level security: request traffic runs as role `relay_app` with `app.ws` set per transaction. A user's first API call creates their personal workspace and seeds the demo project
- EventBridge bus `relay-<stage>`; rule `source: relay.*` to an SQS work queue + DLQ, drained by the worker
- Cognito user pool (Essentials plan, free to 10k MAU): email sign-up, password or passkey sign-in, optional TOTP MFA. Passkey relying party is the CloudFront domain. The SPA reads pool ids from `/config.json`, written by CDK
- Logs with fixed retention; no NAT, RDS Proxy, KMS keys, or provisioned concurrency. Idle cost: Aurora storage plus one Secrets Manager secret (~$0.40/month)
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
