# Accounts

## Sign-in and tokens

| Who | Sends | Checked by | Reaches |
| --- | --- | --- | --- |
| The web app | Cognito ID token | API Gateway | `/api` |
| An agent with a token | `pvt_…`, made in Settings | the API Lambda | `/mcp` |
| An app that signs in, such as claude.ai | `pvto_…`, from OAuth | the API Lambda | `/mcp` |
| A tab opening the WebSocket | one-time ticket | the connect Lambda | live updates |
| GitHub, with news | a signature made with the webhook secret | the API Lambda | `/hooks/github` |

Stephen is its own OAuth 2.1 server for `/mcp` (`services/api/src/oauth.rs`), because Cognito has no dynamic client
registration and claude.ai needs it. People still sign in with Cognito.

1. The client finds the endpoints under `/.well-known/` and registers at `/oauth/register`. Nothing is stored: the client id
   is the registration itself, encoded.
2. It opens `/oauth/authorize`, a page of the web app. The person signs in, sees the address they will be sent to, and picks
   Read and write or Read only.
3. The client trades the one-time code (5 minutes, PKCE S256) at `/oauth/token` for an access token (1 hour) and a refresh
   token (lapses after 90 days without use).
4. Each refresh replaces both. The old pair works for another 60 seconds, for lost replies. Using a code twice, or an old
   refresh token after that, ends the connection.

A connection is a row in `api_tokens`, like a personal token, in the workspace of whoever pressed Allow. It is listed and
revoked in the same place. Only SHA-256 hashes of tokens are stored.

## Who can make an account

`STEPHEN_SIGNUPS` decides. The default, whatever the plan, is `closed`. Only [the hosted app](hosted.md) sets `open`, which
`app.sh` refuses without `STEPHEN_PLAN=free`.

The browser signs up with Cognito directly, not through the API, so the switch is in Cognito: closed, the user pool has
`AllowAdminCreateUserOnly` and refuses `SignUp` from any client. That is the only way in from outside. Passkeys are added
to an account that is signed in, codes by email only confirm an address or reset a password, and OAuth sign-in for agents
starts from a signed-in person. `/config.json` carries the setting too, but only so that the sign-up screen can say that new
accounts are closed.

`bun run ops invite <email>` makes an account either way, with AWS credentials (`AdminCreateUser`). Cognito mails a
temporary password, and the first sign-in asks for a new one. The address counts as verified, because the password was sent
there, so an invited person can also take over a [released](../../README.md#commands) workspace.

Closing changes nothing for accounts that exist, workspaces included. An account that signed up while it was open and hasn't
entered its code yet can still do so.

## Workspaces

Every account gets its own workspace on its first call. It starts empty. Home offers the demo projects, which
`projects.demo` marks so that they can be removed together; nothing adds them unasked.

The workspace always comes from who is calling. Row-level security confines each transaction to it, and foreign keys between
tenant tables include it. [Workspaces and tenancy](../../README.md#workspaces-and-tenancy) in the README has the full list and
the tests that hold it.

## Limits

A stack that strangers can sign up to (`STEPHEN_SIGNUPS=open`) needs limits that hold without the operator watching. They come in layers, cheapest
first, so that traffic without an account never reaches the database and one workspace can't keep it scaled up.

- **A firewall, on a Free stack.** AWS WAF limits what each IP address can ask of CloudFront and of Cognito, and the API refuses
  calls that go around CloudFront ([how](hosted.md#firewall)).
- **Request size.** The API refuses a body over 512 KB (`MAX_BODY` in `services/api/src/main.rs`).
- **Tokens are checked for shape first.** `/mcp` refuses anything that isn't `pvt_` or `pvto_` and 64 hex digits before it
  looks the token up, so junk can't wake Aurora.
- **Text has a length cap.** Every text field people or agents write has a CHECK constraint (0020_limits adds the ones that
  were missing: project, milestone, profile and workspace names, labels, Done-when checks, place paths). A violation
  comes back as 400 naming the field.
- **Plans.** `workspaces.plan` is `own` (no quotas) or `free`. A new workspace takes the column's default, which the ops
  Lambda sets from `STEPHEN_PLAN` on each deploy. On `free`, `enforce_quota` triggers refuse a row past the plan's limit
  (`plan_limit()`): 3 active projects (demo, Spark and Shelf projects don't count), 300 tasks besides the demo ones, 200
  notes and log entries a task, 50 links a task, 20 places, 200 artifacts, 100 tracks and milestones a project, 3 agent
  connections. The refusal is SQLSTATE 53400, which the API returns as 403 with a message that says what to do.
- **A Free stack** (`STEPHEN_PLAN=free`) also counts each token's agent calls in the DynamoDB table, before any query: 60 a
  minute and 2,000 a day, then 429 with `Retry-After`. It leaves out the Jira import and GitHub (the one-time
  import of GitHub or Linear issues stays, and stops at the 300-task quota), allows 3 notification
  devices, holds the API Lambda to 20 at once (once the [account's limit](hosted.md#two-stacks-side-by-side) allows it), and keeps nightly exports 35 days.
