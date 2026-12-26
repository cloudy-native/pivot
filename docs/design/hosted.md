# The hosted app

Stephen has two kinds of stack, built from the same code: your own, and the hosted app that strangers sign up to. Running the
second for people outside your own team or organization, even at no charge, needs the author's written consent
([license](../../LICENSE)). So the [README](../../README.md#deploy-to-aws) and the [install guide](../install.md) describe the
first alone, and this page is for whoever runs the hosted one.

It isn't deployed yet.

## Settings

Two settings in `infra/.env` make a stack the hosted app. Both are left out of `.env.example`.

| Setting | What |
| --- | --- |
| `STEPHEN_PLAN` | `own` (the default): no limits. `free`: [limits](accounts.md#limits) for each workspace and agent token, no Jira import or GitHub, a [firewall](#firewall), nightly exports kept 35 days. Needs `STEPHEN_REGION=us-east-1` |
| `STEPHEN_SIGNUPS` | `closed` (the default): [only invited people](accounts.md#who-can-make-an-account). `open`: anyone who can open the address makes an account with an email address, a password and an emailed code |

To close sign-ups again, set `closed` and deploy. Accounts that exist keep working, and so does a sign-up that was waiting for
its code: delete accounts that are still *Unconfirmed* in the Cognito console if you don't want them.

## Two stacks side by side

Give each stack a clone of its own and an AWS account of its own. Each clone's `infra/.env` names its account, so the same
commands work in both and neither reaches the other's stack. For the hosted one:

```bash
AWS_PROFILE=stephen-hosted
STEPHEN_ACCOUNT=111122223333
STEPHEN_REGION=us-east-1
STEPHEN_STACK=Stephen-hosted
STEPHEN_DOMAIN=app.stephen.cloud
STEPHEN_DB_SIZE=nano
STEPHEN_PLAN=free
STEPHEN_SIGNUPS=closed
```

One clone with two settings files would be riskier. Bun reads `infra/.env` by itself, so a setting missing from the second file
would be filled in from the first.

The domain needs a public zone in the hosted account: a zone for `app.stephen.cloud` there, and an NS record for it in the
`stephen.cloud` zone.

A `free` stack reserves 20 concurrent Lambda runs for its API, and AWS keeps up to 100 of the account's limit unreserved. A new
AWS account may allow only 10 in total. Below 120 the deploy leaves the reservation out while sign-ups are closed, and refuses
to open them. Ask AWS for the usual 1,000 early, because it can take days, and deploy again once it is granted:

```bash
aws service-quotas request-service-quota-increase --region us-east-1 \
  --service-code lambda --quota-code L-B99A9384 --desired-value 1000
```

A workspace keeps the plan it was made with. One made while the stack was `own` has no limits after it becomes `free`.

## What `bun run deploy` checks

`infra/scripts/app.sh` stops before it builds anything if:

- the AWS account isn't `STEPHEN_ACCOUNT` (the ops, bootstrap and website commands check this too);
- `STEPHEN_SIGNUPS` is `open` and the plan isn't `free`, or the account's Lambda limit is below 120;
- the plan is `free` and the region isn't us-east-1, the only place CloudFront's firewall can be made;
- the plan is `free` and the checkout isn't a release tag, or has local changes. A stack whose name ends in `-test` is exempt, so
  `STEPHEN_PLAN=free STEPHEN_REGION=us-east-1 bun run deploy:test` tries the Free plan on a branch;
- the address or plan differs from the live stack's, until you type the stack's name. A new address breaks passkeys, and `free`
  deletes nightly exports older than 35 days.

## Firewall

A `free` stack has two AWS WAF web ACLs (`infra/lib/constructs/firewall.ts`), which limit what one IP address can ask for in
5 minutes. The second is there because browsers call Cognito directly, not through CloudFront.

| Where | Rule | What | Limit |
| --- | --- | --- | --- |
| CloudFront | `oauth` | `/oauth/register` and `/oauth/token` | 100 |
| CloudFront | `mcp` | `/mcp` | 2,000 |
| CloudFront | `api` | `/api/*`, `/.well-known/*` and `/hooks/*` | 2,000 |
| CloudFront | `claude` | Everything from [Anthropic's addresses](https://platform.claude.com/docs/en/api/ip-addresses), which every claude.ai user shares. The three rules above leave them out | 10,000 |
| Cognito | `codes` | Sign-up, sending a code again and a forgotten password: each sends an email | 20 |
| Cognito | `cognito` | Every call | 300 |

**While sign-ups are closed the rules only count.** Before opening them, compare real use with the limits: in the AWS console,
open WAF & Shield, then the web ACL `<stack>-web` (global) or `<stack>-accounts` (us-east-1). A rule that counted anything
would have blocked it. With `STEPHEN_SIGNUPS=open` the rules block, with a 429 that says to try again in a few minutes.

**No way around it.** API Gateway's own address can't have a firewall. So CloudFront adds a secret header to each call
(`x-stephen-edge`, made in Secrets Manager), and the API Lambda answers 403 without it, before it looks at anything else
(`services/api/src/edge.rs`). The deploy updates the Lambda only after CloudFront sends the header everywhere. Such calls still
use up some of the API's shared request limit.

It costs about $15 a month, plus $0.60 for each million requests. It doesn't stop an attack from many addresses, or a slow one.

## Releases

Deploy your own stack first, from `main`. Once it has run a release without trouble, give the hosted clone the same one:

```bash
git fetch --tags && git checkout v1.5.0
cd infra && bun install --frozen-lockfile && bun run deploy
```

Each stack migrates its own database. A migration can't be taken back by deploying an older release, so fix forward. Your own
stack has no limits, so it doesn't try out changes to them: use a test stack for those.
