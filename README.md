# Relay

AI-first minimal work tracker on serverless AWS. Idle cost is ~$0: everything bills per request.

## Layout

| Path | What |
|---|---|
| `services/api` | Rust API Lambda (axum on `lambda_http`), modular monolith behind one HTTP API `$default` route |
| `services/worker` | Rust SQS worker for domain events (partial batch failures, DLQ) |
| `infra` | AWS CDK (TypeScript): one `Relay-<stage>` stack per stage, `dev` and `prod` |
| `web` | SolidJS 2 SPA (Vite, Amplify Auth): sign-in, MFA, passkeys, and the LucidRelay prototype (backlog, board, command bar, fake AI) on IndexedDB |

## Per stage (`Relay-dev`, `Relay-prod`)

- CloudFront + private S3 (OAC) for the SPA; `/api/*` proxied to the HTTP API (same origin, no CORS)
- API Gateway HTTP API, throttled, to the API Lambda (arm64, `provided.al2023`)
- EventBridge bus `relay-<stage>`; rule `source: relay.*` to an SQS work queue + DLQ, drained by the worker
- Cognito user pool (Essentials plan, free to 10k MAU): email sign-up, password or passkey sign-in, optional TOTP MFA. Passkey relying party is the CloudFront domain. The SPA reads pool ids from `/config.json`, written by CDK
- Logs with fixed retention; no VPC, NAT, KMS keys, or provisioned concurrency
- prod: termination protection, bucket and logs retained

Aurora (DIN-353) hooks into `RelayStack.api` (`handler` for DB grants). The API has no JWT authorizer yet: it lands with the first protected route.

## Commands

Needs Rust, Node 24, and [cargo-lambda](https://www.cargo-lambda.info/) (`uv tool install cargo-lambda` bundles zig).

```bash
cd services && cargo test
cd infra && npm ci && npm test
cd infra && npm run build:lambdas && npm run build:web && npm run synth
cd web && npm run dev                                 # prototype, no sign-in, data in IndexedDB
cd web && cp .env.example .env.local && npm run dev   # with sign-in: fill in pool ids from Relay-dev outputs
cd infra && npm run diff:dev
```

Ship to a stage with `npm run deploy:dev` / `deploy:prod` from `infra`. First time per account/region: `npx cdk bootstrap`.
