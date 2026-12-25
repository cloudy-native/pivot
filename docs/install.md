# Install Stephen

Run your private instance today, in your own AWS account. There is nothing to buy: you deploy it once, invite yourself,
and sign in at the address it prints. Hosted sign-ups are coming soon.

## What you need

- An **AWS account**, and the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
  signed in to it with permission to create resources.
- **[Node.js](https://nodejs.org)** 22 or later and **[Bun](https://bun.sh)**.
- **[Rust](https://rustup.rs)** and **[cargo-lambda](https://www.cargo-lambda.info/)**, which build the server:

```sh
brew tap cargo-lambda/cargo-lambda && brew install cargo-lambda   # or: uv tool install cargo-lambda
rustup target add aarch64-unknown-linux-gnu
```

## Deploy it

Get the code:

```sh
git clone https://github.com/cloudy-native/stephen.cloud.git
cd stephen.cloud/infra && bun install
```

Make your settings file, and in it set `STEPHEN_REGION` to the AWS region nearest you. It has to offer Aurora Serverless v2
and Cognito:

```sh
cp .env.example .env
```

Prepare the account for the AWS CDK, once per account and region:

```sh
bun run bootstrap
```

Then deploy. This checks your tools, builds everything and creates the `Pivot` stack
(Stephen's first name, which the stack keeps):

```sh
bun run deploy
```

When it finishes it prints a **WebUrl**. Make your account:

```sh
bun run ops invite you@example.com
```

You get an email with a temporary password (check spam). Open the WebUrl, sign in with it, and choose your own. The first
load after a quiet spell takes about 15 seconds while the database wakes.

Your workspace starts empty. Home offers demo projects to look around in, which you can remove in one step, and shows what to
do first. Then [connect an agent](agents.md).

<img src="images/start.webp" alt="Home in a new workspace: an offer of demo projects, and three steps to get started">

**Nobody else can create an account unless you invite them**, with the same command. Each account gets a separate workspace
that no other account can see, so friends can use your Stephen too; you pay the AWS bill for all of them. To let anyone who
opens the address sign up, set `STEPHEN_SIGNUPS=open` in `infra/.env` and deploy again.

## Use your own domain

Optional. If the domain's DNS is a hosted zone on Route 53 in the same AWS account, add the address you want to
`infra/.env` and deploy again:

```sh
STEPHEN_DOMAIN=stephen.example.com
```

The certificate and DNS records are made for you. Passkeys are tied to the address, so if you change it later, sign in with
your password and add a new one.

## Choose the database size

Optional. Set `STEPHEN_DB_SIZE` in `infra/.env` and deploy again:

| Size | Scales up to | Pauses after |
| --- | --- | --- |
| `nano` | 1 ACU (about 2 GB of memory) | 5 minutes idle |
| `small` | 2 ACUs (about 4 GB) | 15 minutes idle |
| `large` (default) | 4 ACUs (about 8 GB) | 30 minutes idle |

`nano` costs the least and is the smallest Aurora allows, but you wait for the database to wake more often. You can change
size whenever you like: your data stays where it is.

## Update it

The [release notes](../CHANGELOG.md) say what is new. The version you are running is at the bottom of **Settings**.

```sh
git pull
cd infra && bun install && bun run deploy
```

Keep your `infra/.env`: the update has to use the same settings. Database changes are applied for you.

The settings used to start with `PIVOT_`, such as `PIVOT_REGION`. Those names still work, so you can rename them whenever you
like. If a setting is there under both names, the `STEPHEN_` one counts.

If you installed Stephen when it had `dev` and `prod` stages, add `STEPHEN_STACK=Pivot-prod` (or `Pivot-dev`) to `infra/.env` to
keep updating that one, and rename `PIVOT_DOMAIN_PROD` to `STEPHEN_DOMAIN`.

## Connect GitHub

Optional, and there is nothing to set up in AWS. Choose **Connect GitHub** in **Settings** to see
[pull requests on your tasks](guide.md#connect-github). If you change `STEPHEN_DOMAIN` later, disconnect and connect again:
GitHub sends its news to the old address.

## What it costs

Everything bills for use and the database switches off when idle. Expect about $1 a month in fixed costs (storage and two
secrets) plus roughly $0.09 for each hour the database is awake; the exact price depends on the region. Light use comes to
a few dollars a month, and less with a [smaller database](#choose-the-database-size), which switches off sooner.

## Your data

Aurora keeps 35 days of backups, and a nightly export writes everything as JSON to a bucket in your account. Both are on
from the start. The [README](../README.md#commands) has the export and restore commands, and
[how to remove Stephen](../README.md#remove-it).

## Try it without AWS

The app runs in your browser alone, with demo data and no sign-in. Agents can't connect to this version:

```sh
cd stephen.cloud/web && bun install && bun run dev
```
