# Install Pivot

Pivot runs in your own AWS account. There is no hosted version and nothing to buy: you deploy it once, open the address it
prints, and create your account.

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
git clone https://github.com/cloudy-native/relay-the-work-organizer.git pivot
cd pivot/infra && bun install
```

Choose the AWS region nearest you. It has to offer Aurora Serverless v2 and Cognito:

```sh
export RELAY_REGION=us-east-1
```

Prepare the account for the AWS CDK, once per account and region:

```sh
bunx cdk bootstrap aws://$(aws sts get-caller-identity --query Account --output text)/$RELAY_REGION
```

Then deploy. This checks your tools, builds everything and creates the `Pivot-prod` stack:

```sh
bun run deploy:prod
```

When it finishes it prints a **WebUrl**. Open it, choose **Create account**, and confirm the code sent to your email. The
first load after a quiet spell takes about 15 seconds while the database wakes.

Your account starts with a demo project to look around in. Then [connect an agent](agents.md).

## Update it

```sh
git pull
cd infra && bun install && bun run deploy:prod
```

Use the same `RELAY_REGION` as before. Database changes are applied for you.

## What it costs

Everything bills for use and the database switches off when idle. Expect about $1 a month in fixed costs (storage and two
secrets) plus roughly $0.09 for each hour the database is awake; the exact price depends on the region. Light use comes to
a few dollars a month.

## Your data

Aurora keeps 35 days of backups, and a nightly export writes everything as JSON to a bucket in your account. Both are on
from the start. The [README](../README.md#commands) has the export and restore commands.

## Try it without AWS

The app runs in your browser alone, with demo data and no sign-in. Agents can't connect to this version:

```sh
cd pivot/web && bun install && bun run dev
```
