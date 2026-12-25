# Fix a problem

## Stephen doesn't show the latest

| Symptom | Fix |
| --- | --- |
| Something an agent did isn't there | Choose **Refresh** in the menu under your name, or in the command bar (⌘K). On a phone, pull down at the top of a page, if you opened Stephen from your Home Screen. |
| A task is missing from the list or the board | Clear the menus on top. *Later* isn't on the board, and done or dropped tasks need **Show later, done and dropped**. Tasks of projects on the Shelf aren't under **Tasks**. |
| No notification when an agent needs you | Choose **Turn on here** in **Settings**, on each device. On iPhone and iPad, add Stephen to your Home Screen first. Then check that the project isn't muted in its **Project** tab. |

## GitHub doesn't do what you expect

| Symptom | Fix |
| --- | --- |
| Settings says the app may not read something | [Reconnect](github.md#reconnect). |
| A pull request doesn't link itself to its task | Put the task's key in the title or the branch, not only in the description. The project needs the repository under **Places**, and the app has to be allowed to read it. Pull requests from forks, and links you removed, stay unlinked. |
| A merged pull request didn't move its task to Verify | Look for another linked pull request that is still open. Only tasks in Ready or Doing move, once for each merge. |
| A task still waits although the build passed | On a branch or tag, the run has to end after you started waiting. Run it again, or wait for that one run by its address. |
| A build can't be found | Check the workflow's file name and the repository. The app has to be allowed to read that repository. |
| A release didn't close its milestone | The milestone needs the version in its name, such as **1.4** for `v1.4.0`, and no open tasks. Drafts, pre-releases and releases older than the milestone don't count. |
| Security alerts make no tasks | Turn on Dependabot alerts, code scanning or secret scanning in the repository's settings on GitHub. |

## An agent can't connect or do something

| Symptom | Fix |
| --- | --- |
| `401 unknown or revoked access token` | Check for a stray space or newline in the token; create a new one if it was revoked. |
| `this access token is read-only` | The tool needs a Read and write token. |
| `429 rate_limited` | Only on a hosted Free Stephen: each token gets 60 calls a minute and 2,000 a day. Wait the `Retry-After` seconds, or move to your own Stephen stack. |
| `403 Free Stephen allows …` | A hosted Free workspace is full (projects, tasks, connections and so on). Remove some, or move to your own Stephen stack. |
| Agent can't find the project | Add the repo's git remote or local path as a place on the project, or pass `project` to `checkin`. |
| Work isn't attached to a session | Your client isn't sending `Mcp-Session-Id`, or you used a read-only token. |
| Client says SSE / 405 on GET | Set the transport to Streamable HTTP (`type: "http"`, `httpUrl` in Gemini, `streamableHttp` in Cline). |
| Client tries to sign in with OAuth though you gave it a token | The token is wrong, revoked or not being sent. Check the header, or let it sign in. |
| claude.ai can't connect | Check the URL ends in `/mcp`, and that **OAuth client** is **Register automatically** if it shows. Then remove the connector and add it again. |
| Skills don't appear | Start a new session; check the folder holds `stephen-*/SKILL.md` directly, not a nested `skills/` folder. |

Still stuck? [Open an issue](https://github.com/cloudy-native/stephen.cloud/issues).
