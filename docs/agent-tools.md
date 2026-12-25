# Tools and command line

What an agent can ask of Stephen, and how to use the same tools from a script. To connect one first, see
[Connect your agents](agents.md).

## Tools

Tools are verbs, so an agent never needs field names or status ids. Tasks are named by key (`PIVO-12`), projects by
key or name. ✎ marks tools that need a write token. Every task and project in a reply has a `url` that opens it in the
app, for a message to you or a pull request description.

| Tool | What it does |
| --- | --- |
| `checkin` ✎ | Start of every session. Finds the project by git remote, then path (or `project`), and returns its brief, rules, places, open milestones with days left and progress, how you work (`human`: your work style, priorities and persona from Settings), what needs you, what you answered (`answered`), where the last session stopped (`lastSession`), Doing tasks with their latest `next`, quiet days and PRs, the next ready ones and today's plan. With [GitHub connected](github.md), `prStatus` says how each PR stands (`state`, `checks`, and `threads`, the number of unresolved review threads) and `reviews` lists open PRs that wait for you. Pass `ephemeral: true` in a cloud sandbox or CI so the throwaway path isn't saved. |
| `whats_next` | Ready tasks, ranked: today's plan first, then high priority, then those whose milestone is late or due within 7 days, then your order. Each names its open `milestone` and its `due` date. Tasks waiting on another task or a build are left out; `blocked` counts them. |
| `get` | One task with description, Done-when checks, work log, links, blocks, builds it waits for and artifacts. |
| `search` | Find tasks by key or by words in the title, description, labels, notes or work log, by project, milestone and status. `total` counts every match; `limit` (20, at most 50) sets how many come back. |
| `projects` | Projects, filtered by stage. |
| `standup` | Needs-you steps by place and since when each has waited, tasks to verify, Doing tasks with quiet days and PRs (and `prStatus` and `reviews`, as in `checkin`), active projects with idle days (no briefs or rules; `checkin` has those), open `milestones` with days left and progress, waking projects, and a recommendation for each stale project and each milestone that is late, due within 7 days with open work, finished but still open, or has its release out on GitHub. |
| `changes` | What changed since a moment (`since`: "monday", "yesterday", "3d", a date, or "last looked", when you last had History open), on one project or all: what each session did, unfinished ones too, the net effect on each task with who did it, other changes, and what waited for you and how long. [Narrow it](#ask-what-changed) with `by` and `kind`. With `task`, that task's full history, before and after, even if it was deleted. |
| `where` | Where a project's work lives, and whether this device can reach it. |
| `capture` ✎ | A task or bug from one sentence (with optional Done-when checks, track, milestone, `priority`, `links` to attach and the task keys it is `blockedBy`), or a new idea (`kind: "spark"`). It files everything or nothing. |
| `start` ✎ | Move a task to Doing and claim it for this session. Returns your answer if you gave one. Fails, naming who, if another agent's session holds it; `takeOver: true` takes it, only when you say so. A claim lapses when its session wraps up or goes an hour without touching the task. |
| `log` ✎ | Work-log entry: `did`, `found`, `next`. |
| `link` ✎ / `unlink` ✎ | Attach or remove a PR, commit, branch, doc, deploy or URL. |
| `needs_you` ✎ | Hand a step to the human, with `where` it happens (a device, an account, or "Decide"). For a decision, 2 to 4 `choices` become buttons on Home. You get a [notification](devices.md#get-a-notification-when-an-agent-needs-you) if you turned them on. |
| `answer` ✎ | Record what you told the agent about a step: done, or what you decided. The task goes back to Ready with your answer. |
| `verify` ✎ | Record evidence for Done-when checks; moves the task to Verify, or on to Done with `close: true` once every check has evidence. |
| `done` ✎ / `drop` ✎ | Move a task to Done (warns if checks lack evidence), or let it go with a reason or the task that supersedes it. |
| `update` ✎ / `block` ✎ | Edit a task (title, priority, track, milestone, checks, status, rank); record that one task blocks another. |
| `wait_for_build` ✎ | Make a task wait for a GitHub Actions workflow: its file (`workflow`) and the branch, tag or full commit hash (`ref`), or the address of one run. It is blocked until a run passes, whose files become its artifacts. If the run fails, a task in Ready or Doing goes to Needs you with the job that failed, and comes back when it runs again. `remove: true` stops waiting. Needs [GitHub connected](github.md). |
| `plan_day` ✎ | Read today's Must and Stretch with carry-over counts, or replace them. |
| `project_stage` ✎ | Spark, exploring, building, shipped, paused (wake date or note), abandoned (note), retired. |
| `project_update` ✎ | Name, badge, colour, brief, rules, idle window. |
| `track_add` ✎ | Add a track. |
| `milestone_add` ✎ / `milestone_update` ✎ | Add a milestone with what done looks like and an optional date, or change those, rename it, or close it (`state`: done or dropped), which returns the `openTasks` left in it and its `artifacts`. An unknown name is refused, with the names there are. When `capture` or `update` makes a milestone because the name is new, the reply says so (`newMilestone`). |
| `place_add` ✎ / `place_remove` ✎ | Record or remove where the work lives (local folder per device, git remote, synced folder, cloud, site, app). |
| `artifact` ✎ / `artifact_remove` ✎ | Record or remove an output worth finding again (build, release, doc, video, site, dataset, model). It goes under its task's milestone unless you name another. |
| `merge_projects` ✎ | Fold one project into another. |
| `delete_task` ✎ / `delete_project` ✎ | Remove mistakes for good. The key must be typed back, and only a spark, abandoned or retired project can go. Marked destructive, so good clients ask first. |
| `wrap_up` ✎ | End the session with a summary and cost, and optionally propose tomorrow's plan. |

### Ask what changed

| You ask | The agent calls `changes` with |
| --- | --- |
| What did each session do since Monday? | `since: "monday"` |
| What happened since I last looked? | `since: "last looked"` |
| What did I decide this week? | `by: "human"` |
| What did Codex do? | `by: "codex"` |
| Did an agent delete anything? | `by: "agents"`, `kind: "deletes"` |
| What shipped? | `kind: "builds"` |
| Which sessions stopped halfway? | `kind: "stopped"` |

`kind` is one of `finished`, `needs_you`, `waiting` (what waits for you now), `deletes` (also drops, merges and revoked
tokens), `builds` (builds and releases), `rules` (a project's brief, rules or stage), `log`, `links` and `stopped`.

Log entries, links and other changes made in a session are listed under that session only. If there are more sessions than
`limit`, the reply has a `next`; pass it as `before` for the older ones.

## Resources

`stephen://today`, `stephen://needs-you`, and per project `stephen://project/{key}/brief`, `/rules` and `/places`. Clients
that support resources (Claude Code's `@` mentions, for example) can attach them to a prompt.

## Prompts

`standup`, `plan-my-day`, `wrap-up`, `triage-ideas` and `revive-project` (takes a project). In Claude Code they show
up as `/mcp__stephen__standup` and so on. The [skills](agents.md#agent-skills) are fuller versions of the same routines.

## The command line

For CI, scripts and agents that can't use MCP there is `stephen`, one file that needs [Node.js](https://nodejs.org) 20 or later (or
Bun) and nothing else. It calls the tools above, with the same token and the same rules.

```sh
mkdir -p ~/.local/bin   # or any folder on your PATH
curl -fsSL https://raw.githubusercontent.com/cloudy-native/stephen.cloud/main/cli/stephen.mjs -o ~/.local/bin/stephen
chmod +x ~/.local/bin/stephen

export STEPHEN_URL=https://<your-stephen> STEPHEN_TOKEN=pvt_...
export STEPHEN_SESSION=$(stephen session)   # optional: ties the work together and claims what you start
```

| Command | What it does |
| --- | --- |
| `stephen next [PROJECT] [--limit N]` | Ready tasks, best first (`whats_next`) |
| `stephen get TIDE-12` | The task with its checks, links and work log |
| `stephen start TIDE-12 [--take-over]` | Move it to Doing. With a session, claim it |
| `stephen log TIDE-12 "Fixed the export" [--found TEXT] [--next TEXT]` | Add a work-log entry |
| `stephen done TIDE-12 --evidence "1=tests pass, run 4312"` | Move it to Done with evidence for each Done-when check, by number. If some still lack it, the task goes to Verify and the command fails |
| `stephen done TIDE-12 [--because TEXT]` | Move it to Done without evidence, saying why |

Add `--json` for the server's reply as JSON. Errors go to standard error and say what to fix. The exit status is 0 when it
worked, 1 when Stephen refused or couldn't be reached, and 2 for wrong usage or settings. In CI, keep the token in the CI's
secrets. For anything else, use MCP or [curl](#try-it-with-curl).

## Try it with curl

Useful for checking a token or scripting (for everyday work there is [a command](#the-command-line)). Keep the session id from `initialize` and send it back:

```sh
P=https://<your-stephen>/mcp
AUTH="Authorization: Bearer $STEPHEN_TOKEN"
J="Content-Type: application/json"

# 1. initialize: note the mcp-session-id response header
SID=$(curl -si "$P" -H "$AUTH" -H "$J" -d '{"jsonrpc":"2.0","id":1,"method":"initialize",
  "params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' \
  | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}' | tr -d '\r')

# 2. list tools
curl -s "$P" -H "$AUTH" -H "$J" -H "Mcp-Session-Id: $SID" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 3. call one
curl -s "$P" -H "$AUTH" -H "$J" -H "Mcp-Session-Id: $SID" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"standup","arguments":{}}}'

# 4. end the session
curl -s -X DELETE "$P" -H "$AUTH" -H "Mcp-Session-Id: $SID"
```

A read-only token gets no session id; that's expected.
