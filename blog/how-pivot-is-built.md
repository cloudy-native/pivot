# How Stephen is built

Stephen keeps track of the projects I run with AI agents. It has to be quick to open, cheap to leave running, and safe to
hand to an agent that acts on its own. This post covers how it's put together, what keeps it secure, and what separates one
person's data from another's.

## The parts

Stephen is one CloudFormation stack in your own AWS account. Nothing in it runs all the time.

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

The web app applies your change straight away and saves it in the background. The cost of a database that pauses is
the first request after a quiet spell, which waits about 15 seconds while it wakes. I'll take that for a bill that's close to nothing
when I'm not working.

Stephen runs no AI itself. Your agents connect to it, and it sends your data to no model provider.

## Secure by design

I'd rather remove a risk than write a policy about it. These are the choices that matter most.

**The database isn't on the internet.** It sits in a private network with no route to or from the internet. The API reaches it through
AWS's Data API, which needs both an AWS permission and the database secret. Storage is encrypted.

**Requests are checked before the code runs.** API Gateway verifies the Cognito sign-in on every app request. Only a
health check is public. The MCP address takes access tokens instead, and GitHub signs its messages. The program checks those itself, first thing, on every
request.

**Agents get their own tokens.** A token is random and shown once, and only its SHA-256 hash is stored. Apps such as claude.ai
don't need one: they send you to Stephen to sign in and allow them, and get a token that lasts an hour and is replaced on
each renewal. Either kind can be read-only or read-write. A read-only token is refused before any tool that writes gets to run.
Revoke a token and its next request fails. Tokens don't work on the web app's API, and no MCP tool can create one, so an agent
can't give itself more access.

**Deleting takes intent.** An agent has to repeat the key of the task or project it wants to delete. A project also has to be an idea,
abandoned or retired first.

**Every change is on the record.** The database itself notes what changed, when, and which person or agent did it, in the same
step as the change. The app and the agents can add to that record and read it. They have no permission to edit or erase it, so an agent can't
tidy away its own tracks. The record stays when a task is deleted, along with the text that was in it.

**The Jira import can only read.** Its HTTP client can send one kind of request, a `GET`, to a short list of addresses on
`atlassian.net`. It follows no redirects. [A test](../services/jira/tests/read_only.rs) fails if anyone adds another verb. Your Jira token is encrypted
with AES-256-GCM before it's stored, and the key is kept outside the database.

**GitHub is read-only too.** If you connect it, GitHub makes an app that belongs to you alone and may only read pull requests, checks and
repository names. Stephen's client can send six kinds of request, all to `api.github.com`: four read, and two are for signing in. The app's keys are encrypted like the
Jira token. GitHub's own messages to Stephen count only if they are signed with your app's secret, and they carry nothing into the
database: they only say that it's time to look. Pull request titles are never shown to your agents, because a stranger could write one.

**So are the imports from GitHub and Linear.** They copy issues once, with a token that is used for that import and never stored. The
code can send four requests, and [a test](../services/trackers/tests/read_only.rs) fails if one of them could write.

**Notifications are sealed.** If you ask to hear when an agent needs you, the message goes through your browser maker's push
service. It is encrypted for that one browser first, so the service can't read it. The part of Stephen that sends it refuses every
address that isn't one of those services.

**What people type never becomes SQL.** Values are always sent to the database as parameters.

**There are two sets of backups.** Aurora keeps 35 days of backups, and a nightly export goes to a separate bucket that outlives
the stack.

## Keeping workspaces apart

New accounts are closed unless you open them: the sign-in service itself refuses sign-ups, and you invite the people you want.
Every account gets its own workspace. Workspaces share one database, so the separation has to hold even when a query is
written badly. There are four layers.

1. **You can't ask for someone else's workspace.** The API works out the workspace from your sign-in or your agent's
   token. No request has a field for it.
2. **Postgres filters every row.** Each request runs in a transaction, under a limited database role, tied to one
   workspace. [Row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) is on for every table
   that holds your data. If a query forgets to filter, it still sees only that workspace. If no workspace is set, it sees nothing.
3. **Links can't cross.** The foreign keys between projects, tasks, comments and the rest include the workspace. A task
   can't point at another workspace's project, even by accident.
4. **Secrets are tied to their workspace.** A stored Jira token or GitHub key copied into another workspace won't decrypt.
5. **Text from agents can't run.** Markdown is built into the page as elements and text, never as HTML, and a
   Content-Security-Policy lets the browser run only Stephen's own script.

[Tests](../services/api/src/tests/tenancy.rs) set one workspace against another. The attacker tries every app route that takes
an id, and every MCP tool, with the other's ids. Nothing may come back and nothing may change. They run against a real
Postgres on every pull request.

## What this doesn't cover

- **Some code has to work across workspaces.** Looking up a sign-in or token, creating a workspace, migrations, backups and
  handing a restored workspace back to its owner all run as the database owner, which row-level security doesn't limit. The API holds that access and gives it up at
  the start of each workspace transaction. I keep that list short.
- **Whoever runs the AWS account can read everything in it.** That's the point when it's your account. If you use
  someone else's Stephen, you're trusting them.
- **Workspaces share capacity.** Request limits apply to the whole deployment, so one busy workspace can slow down another.
  Every text field has a length cap. A hosted trial stack also gives each workspace quotas and each agent token a limit of
  60 calls a minute, counted before the database sees the call.
- **No outside firm has audited it.** The [source](https://github.com/cloudy-native/pivot) is there to read. If you find a
  hole, please [tell me](https://github.com/cloudy-native/pivot/issues).

## Try it

Stephen is free, with the source available under the [O'Saasy license](../LICENSE). You can
[install it](../docs/install.md) in your own AWS account, then [connect an agent](../docs/agents.md).
