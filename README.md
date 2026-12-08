# Relay

AI-first minimal work tracker on serverless AWS. Idle cost is ~$0: everything bills per request.

## Layout

| Path | What |
|---|---|
| `services/api` | Rust API Lambda (axum on `lambda_http`), modular monolith behind one HTTP API `$default` route |
| `services/worker` | Rust SQS worker for domain events (partial batch failures, DLQ) |
| `infra` | AWS CDK (TypeScript): one `Relay-<stage>` stack per stage, `dev` and `prod` |
| `web` | React SPA (later story). Until `web/dist` exists, a placeholder page ships |

## Per stage (`Relay-dev`, `Relay-prod`)

- CloudFront + private S3 (OAC) for the SPA; `/api/*` proxied to the HTTP API (same origin, no CORS)
- API Gateway HTTP API, throttled, to the API Lambda (arm64, `provided.al2023`)
- EventBridge bus `relay-<stage>`; rule `source: relay.*` to an SQS work queue + DLQ, drained by the worker
- Logs with fixed retention; no VPC, NAT, KMS keys, or provisioned concurrency
- prod: termination protection, bucket and logs retained

Aurora (DIN-353) and Cognito (DIN-354) come as separate stories; they hook into `RelayStack.api` (`httpApi` for the JWT authorizer, `handler` for DB grants).

## Commands

Needs Rust, Node 24, and [cargo-lambda](https://www.cargo-lambda.info/) (`uv tool install cargo-lambda` bundles zig).

```bash
cd services && cargo test
cd infra && npm ci && npm test
cd infra && npm run build:lambdas && npm run synth
cd infra && npm run diff:dev
```

Ship to a stage with `npm run deploy:dev` / `deploy:prod` from `infra`. First time per account/region: `npx cdk bootstrap`.
