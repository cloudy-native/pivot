# How Stephen is built

Stephen is where you and your AI agents manage projects together. It has to be quick to open, cheap to leave running, and
safe to hand to an agent that acts on its own. This post covers how it's put together, what keeps it secure, and what
separates one person's data from another's.

## The parts

Stephen is one CloudFormation stack in your own AWS account. No server in it runs all the time.

<img src="../docs/images/blog-parts.svg" width="600" alt="Diagram: the web app and your agents both reach one Rust program through CloudFront and API Gateway. The program works on the PostgreSQL database, which pauses when idle. After a change it sends open tabs a version number over a WebSocket, and the tab fetches the new state.">

| Part | What it is |
|---|---|
| Web app | SolidJS, served from a private S3 bucket through CloudFront |
| API | One Rust program on AWS Lambda, behind API Gateway |
| Agent access | An MCP server at `/mcp`, in the same Rust program |
| Database | Aurora Serverless PostgreSQL, which pauses when nobody is using it |
| Sign-in | Amazon Cognito, with passwords or passkeys |
| Jira import | A second Rust Lambda, fed by a queue |
| Live updates | A WebSocket that says "something changed", never what; the app then fetches it like anything else |

The API is a single program on purpose. The web app and the agents go through the same code, so a rule about tasks or
projects is written once and applies to both. Most queries build their JSON inside Postgres and the API passes it along,
which keeps the Rust side small.

The web app shows your change straight away and saves it in the background. On a live install with the smallest database
size, a new task was on screen in about 6 milliseconds and saved in about 0.8 seconds
([how that was measured](../docs/speed.md)).

A database that pauses has a price: the first request after a quiet spell waits about 15 seconds while it wakes. In return,
the bill is close to nothing when nobody is working. That's why an open tab never asks the database for news on a timer. It
waits to be told, and the part that tells it doesn't touch that database.

There's no AI in Stephen. Your agents connect to it, and it sends your data to no model provider.

## Secure by design

Removing a risk beats writing a policy about it. These are the choices that matter most.

### Getting in

**The database isn't on the internet.** It sits in a private network with no route to or from the internet. The API reaches
it through AWS's Data API, which needs both an AWS permission and the database secret. Storage is encrypted.

**Requests are checked before they reach your data.** API Gateway verifies the Cognito sign-in on every request the app
makes. A few addresses can't work that way, and the program checks those itself: agents send an access token, and GitHub
signs its messages. What's left open to anyone is the app's own files, a health check and the steps an agent's app
takes to ask for access, which give nothing away until you press Allow.

**Agents get their own access.** A token you make in Settings is random and shown once, and only its SHA-256 hash is stored.
Apps such as claude.ai don't need one: they send you to Stephen to sign in and allow them, and get a token that lasts an hour
and is replaced on each renewal.

<img src="../docs/images/consent.webp" width="380" alt="Let Claude use your Stephen? A choice between read and write or read only, and an Allow button">

Either kind can be read-only or read and write. A read-only token is refused before any tool that writes gets to run. Revoke
a token and its next request fails. Tokens don't work on the web app's API, and no MCP tool can create one, so an agent can't
give itself more access.

<img src="../docs/images/tokens.webp" alt="Settings: three connected agents, one of them read-only, each with a Revoke button">

### What agents can do

**Deleting takes intent.** An agent has to repeat the key of the task or project it wants to delete. A project also has to
be an idea, abandoned or retired first.

**Changes go on the record.** The database itself notes what changed, when, and which person or agent did
it, in the same step as the change. The app and the agents can add to that record and read it. They have no permission to
edit or erase it, so an agent can't tidy away its own tracks. The record stays when a task is deleted, along with the text that was in
it. Only small things are left out, such as the order of a list and your plan for the day.

<img src="../docs/images/history.webp" alt="A project's History: each change with its time, who made it, and the value before and after">

**Text from agents can't run.** Markdown is built into the page as elements and text, never as HTML, and a
Content-Security-Policy lets the browser run only Stephen's own script files.

**What people and agents type never becomes SQL.** Values are always sent to the database as parameters.

### What Stephen can reach

**The Jira import can only read.** Its HTTP client can send one kind of request, a `GET`, to a short list of addresses on
`atlassian.net`. It follows no redirects. [A test](../services/jira/tests/read_only.rs) fails if anyone adds another verb.
Your Jira token is encrypted with AES-256-GCM before it's stored, and the key is kept outside the database.

**GitHub is read-only too.** If you connect it, GitHub makes an app that belongs to you alone and may only read pull
requests, checks, builds, releases and security alerts. GitHub's permission for releases also covers code, but Stephen has
no request that reads code. Stephen's client can send fifteen kinds of request, all to `api.github.com`: thirteen read, and
two are for signing in. If a repository was renamed, it follows GitHub's redirect, but only to the same request on
`api.github.com`. The app's keys are encrypted like the Jira token. GitHub's own messages to Stephen count only if they
are signed with your app's secret, and they carry nothing into the database: they only say that it's time to look. Pull
request titles are never shown to your agents, because a stranger could write one. Neither is the text of a security alert.
When GitHub finds a leaked key, Stephen asks for the alert without the key.

**So are the imports of GitHub and Linear issues.** They copy issues once, with a token that is used for that import and
never stored. The code can send four requests, and [a test](../services/trackers/tests/read_only.rs) fails if one of them
could write.

**Notifications are sealed.** If you ask to hear when an agent needs you, the message goes through your browser maker's push
service. It is encrypted for that one browser first, so the service can't read it. The part of Stephen that sends it refuses
every address that isn't one of those services.

### If something is lost

**There are two sets of backups.** Aurora keeps 35 days of backups, and a nightly export goes to a separate bucket that
outlives the stack.

## Keeping workspaces apart

On your own Stephen, only people you invite get an account: the sign-in service itself refuses sign-ups. Every account gets its own workspace. Workspaces share one database, so the separation has to hold even when a query is
written badly.

<img src="../docs/images/blog-workspaces.svg" width="600" alt="Diagram: a request from Ana's agent runs a query that forgot to filter by workspace. The workspace comes from the token, and Postgres checks every row against it, so only Ana's two tasks come back and Ben's two are never returned.">

There are four layers.

1. **You can't ask for someone else's workspace.** The API works out the workspace from your sign-in or your agent's
   token. No request has a field for it.
2. **Postgres filters every row.** Each request runs in a transaction, under a limited database role, tied to one
   workspace. [Row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) is on for every table
   that holds your data. If a query forgets to filter, it still sees only that workspace. If no workspace is set, it sees
   nothing.
3. **Links can't cross.** The foreign keys between projects, tasks, comments and the rest include the workspace. A task
   can't point at another workspace's project, even by accident.
4. **Secrets are tied to their workspace.** A stored Jira token or GitHub key copied into another workspace won't decrypt.

[Tests](../services/api/src/tests/tenancy.rs) set one workspace against another. The attacker tries every app route that takes
an id, and every MCP tool, with the other's ids. Nothing may come back and nothing may change. They run against a real
Postgres on every pull request.

## What this doesn't cover

- **Some code has to work across workspaces.** Looking up a sign-in or token, creating a workspace, migrations, backups and
  handing a restored workspace back to its owner all run as the database owner, which row-level security doesn't limit. The
  API holds that access and gives it up at the start of each workspace transaction. The list is short, and
  [a test](../services/db/tests/tenancy.rs) fails if it grows.
- **Whoever runs the AWS account can read everything in it.** That's the point when it's your account. If you use
  someone else's Stephen, you're trusting them.
- **Workspaces share capacity.** Request limits apply to the whole deployment, so one busy workspace can slow down another.
  Every text field has a length cap, and a request can't be larger than 512 KB. A deployment set up for the public can also
  give each workspace quotas and hold each agent token to 60 calls a minute and 2,000 a day, counted before the database
  sees the call. A firewall in front of it limits what each IP address can ask for.
- **No outside firm has audited it.** The [source](https://github.com/cloudy-native/stephen.cloud) is there to read. If you find a
  hole, please [report it](https://github.com/cloudy-native/stephen.cloud/issues).

## Try it

Stephen is free, with the source on GitHub under the [O'Saasy license and one additional term](../LICENSE): run it for
yourself or your own team or organization, but hosting it for others, free or paid, needs written consent first. You can
[run your private instance today](../docs/install.md), in your own AWS account, then [connect an agent](../docs/agents.md).
Hosted sign-ups are coming soon.
