# Connect your agents

For the app itself, see [Using Stephen](guide.md). For what an agent can call once it is connected, see [Tools and command
line](agent-tools.md).

Stephen is an organiser. It does no AI itself: your coding agents connect to it over MCP, check in to a project, log
what they did, hand you the steps only you can do, and finish work with evidence.

## Tokens and access

- **Endpoint**: `https://<your-stephen>/mcp` (for the hosted instance, the app's own address plus `/mcp`). It speaks
  MCP Streamable HTTP: JSON-RPC over `POST`, one message per request, JSON replies, no server-sent stream (`GET`
  returns 405). Protocol versions `2025-11-25`, `2025-06-18` and `2025-03-26`.
- **Token**: open **Settings → Connect an agent (MCP)**, name the token after the agent ("Claude Code on MacBook"),
  pick a scope, and **Create token**. It starts with `pvt_` and is shown once. Send it on every request as
  `Authorization: Bearer pvt_...`. Revoke it from the same list; the list shows when each token was last used.

  <img src="images/connect.webp" width="480" alt="Settings: a new token with the Claude Code command and mcp.json to copy">

- **Scopes**:
  - **Read and write**: every tool. Use this for agents that do work.
  - **Read only**: `whats_next`, `get`, `search`, `where`, `standup`, `projects`, `changes`, plus all resources and prompts.
    Any other tool (including `checkin`, which records a session) returns "this access token is read-only". Use it
    for dashboards, reporting agents or anything you don't fully trust.
- **One token per agent and machine**, so a leaked or retired one can be revoked alone.
- **Sessions**: with a write token, `initialize` opens a Stephen session and returns its id in the
  `Mcp-Session-Id` response header. Clients that follow the spec (all the ones below) send it back on every later
  request, which ties work-log entries, links and artifacts to that session. `wrap_up` (or `DELETE /mcp` with the
  header) ends it. The next `checkin` starts a new session, even though the client keeps sending the same id. If you script the server by hand, you must copy that header yourself (see the
  [curl example](agent-tools.md#try-it-with-curl)).
- **Sign-in (OAuth)**: apps that can open a browser, such as claude.ai, don't need a token. They send you to your Stephen
  to sign in and choose **Read and write** or **Read only** ([below](#claudeai-web-mobile-claude-desktop)). The
  connection reaches the workspace of the account you sign in with and no other, is listed in the same place as tokens,
  and is revoked there. It lapses after 90 days without use.
- The REST API (`/api`) accepts neither; it is for the web app only.

Below, replace `https://<your-stephen>/mcp` with your address and `pvt_...` with your token. Where a client can read
an environment variable, prefer that to pasting the token into a file:

```sh
export STEPHEN_TOKEN=pvt_...   # in ~/.zshrc or ~/.bashrc
```

## Connect an agent

Name the server `stephen`: the skills and the server's own instructions refer to it by that name.

### Claude Code

```sh
claude mcp add --transport http --scope user stephen https://<your-stephen>/mcp \
  --header "Authorization: Bearer pvt_..."
```

`--scope user` makes it available in every repo on this machine (it is saved in `~/.claude.json`). Leave it out to
add it to the current project only, or use `--scope project` to write a shared `.mcp.json` (don't commit a token;
use `"Authorization": "Bearer ${STEPHEN_TOKEN}"` in that file instead). Check with `claude mcp list` or `/mcp` inside a
session. Then install the [skills](#agent-skills).

### claude.ai (web, mobile, Claude Desktop)

No token needed: you sign in to Stephen and allow it. One connector covers claude.ai on the web, the mobile apps and
Claude Desktop.

1. In claude.ai, open **Customize → Connectors → Add custom connector**. On a Team or Enterprise plan, an owner first
   adds it under **Organization settings → Connectors → Add → Custom**, and each member then connects with their own
   Stephen account.
2. Name it `stephen` and enter the URL `https://<your-stephen>/mcp`. Leave the OAuth client ID and secret empty.
3. If it asks for more, choose **Authentication: Sign in now** and **OAuth client: Register automatically**. (Stephen
   doesn't support *Claude's published identity*.)
4. **Add**, then **Connect**. Your Stephen opens: sign in, check that it says you'll be sent to **claude.ai**, choose the
   access, and **Allow**.

<img src="images/consent.webp" width="340" alt="Stephen asks: let Claude use your Stephen? You will be sent to claude.ai. Read and write, or read only.">

In a chat, turn it on from **+ → Connectors**. To disconnect, press **Revoke** next to "Claude (claude.ai)" in Stephen's
**Settings → Connect an agent (MCP)**, and remove the connector in claude.ai.

<img src="images/tokens.webp" width="560" alt="Settings: three connections with their access and when each was last used">

Only allow a connection you just started yourself. An app can call itself anything, so go by the address the page says
you'll be sent to.

### Claude Desktop with a token

To use a token of its own instead of the claude.ai connector, bridge with
[`mcp-remote`](https://github.com/geelen/mcp-remote) (needs Node.js). Edit
`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or
`%APPDATA%\Claude\claude_desktop_config.json` (Windows), or open it from **Settings → Developer → Edit Config**:

```json
{
  "mcpServers": {
    "stephen": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "https://<your-stephen>/mcp",
        "--transport", "http-only",
        "--header", "Authorization:${STEPHEN_AUTH}"
      ],
      "env": { "STEPHEN_AUTH": "Bearer pvt_..." }
    }
  }
}
```

There is no space after `Authorization:` on purpose (Windows mangles spaces in `args`); the space in the `env` value
is fine. Quit and reopen Claude Desktop.

### Cursor

`~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "stephen": {
      "url": "https://<your-stephen>/mcp",
      "headers": { "Authorization": "Bearer ${env:STEPHEN_TOKEN}" }
    }
  }
}
```

Enable it under **Cursor Settings → MCP**. Cursor's cloud agents don't read `~/.cursor/mcp.json`.

### VS Code (GitHub Copilot agent mode)

`.vscode/mcp.json` in the workspace, or the user file from **MCP: Open User Configuration**. VS Code asks for the
token once and stores it securely:

```json
{
  "inputs": [
    { "type": "promptString", "id": "stephen-token", "description": "Stephen access token (pvt_...)", "password": true }
  ],
  "servers": {
    "stephen": {
      "type": "http",
      "url": "https://<your-stephen>/mcp",
      "headers": { "Authorization": "Bearer ${input:stephen-token}" }
    }
  }
}
```

For the Copilot CLI and Copilot coding agent, which don't support `${input:...}`, use `~/.copilot/mcp-config.json`
or a workspace `.mcp.json` with an environment variable:

```json
{
  "mcpServers": {
    "stephen": {
      "type": "http",
      "url": "https://<your-stephen>/mcp",
      "headers": { "Authorization": "Bearer ${STEPHEN_TOKEN}" }
    }
  }
}
```

### Windsurf

Open **Cascade → MCP servers → Open MCP config file** (`mcp_config.json`; on older installs
`~/.codeium/windsurf/mcp_config.json`):

```json
{
  "mcpServers": {
    "stephen": {
      "serverUrl": "https://<your-stephen>/mcp",
      "headers": { "Authorization": "Bearer ${env:STEPHEN_TOKEN}" }
    }
  }
}
```

Then press **Refresh** in the MCP panel.

### Codex CLI

`~/.codex/config.toml`; Codex reads the token from the environment variable you name:

```toml
[mcp_servers.stephen]
url = "https://<your-stephen>/mcp"
bearer_token_env_var = "STEPHEN_TOKEN"
```

Check with `codex mcp list`, or `/mcp` in a session.

### Gemini CLI

```sh
gemini mcp add --scope user --transport http \
  --header "Authorization: Bearer pvt_..." stephen https://<your-stephen>/mcp
```

Or by hand in `~/.gemini/settings.json` (all projects) or `.gemini/settings.json` (one). Use `httpUrl`, not `url`
(`url` means the older SSE transport):

```json
{
  "mcpServers": {
    "stephen": {
      "httpUrl": "https://<your-stephen>/mcp",
      "headers": { "Authorization": "Bearer pvt_..." }
    }
  }
}
```

Check with `/mcp` in a session.

### Cline

**MCP Servers → Configure → Configure MCP Servers** opens `cline_mcp_settings.json`. Set `type` to
`streamableHttp`; without it Cline falls back to the legacy SSE transport and fails:

```json
{
  "mcpServers": {
    "stephen": {
      "type": "streamableHttp",
      "url": "https://<your-stephen>/mcp",
      "headers": { "Authorization": "Bearer pvt_..." },
      "disabled": false,
      "autoApprove": ["whats_next", "get", "search", "standup", "projects", "where", "changes"]
    }
  }
}
```

`autoApprove` lists the read-only tools, so Cline only asks before writes.

### Any other client

Most clients accept this shape (some call the transport `http`, `streamable-http` or `streamableHttp`):

```json
{
  "mcpServers": {
    "stephen": {
      "type": "http",
      "url": "https://<your-stephen>/mcp",
      "headers": { "Authorization": "Bearer pvt_..." }
    }
  }
}
```

A client that only runs local (stdio) servers can use the `mcp-remote` bridge shown for Claude Desktop.

## Agent skills

The repo's [`skills/`](../skills) folder holds 14 skills in the open
[Agent Skills](https://agentskills.io) format (`SKILL.md` per folder). Each teaches an agent one Stephen routine. The
agent loads a skill when your words match its description, or you can call it by name. [Skills by example](skills.md) shows a
conversation and a picture for each.

| Skill | Say | What it does |
| --- | --- | --- |
| `stephen-standup` | "run my standup" | Gathers needs-you, verify, stale and waking projects, then asks about each judgment call before changing anything. |
| `stephen-checkin` | "check in", or just start a session | Checks in with remote, path, branch, device and model; reads the rules; picks a task with you; `start`s it. |
| `stephen-wrap-up` | "wrap up", "end of session" | Logs, links PRs and commits, records artifacts and needs-you steps, proposes tomorrow, calls `wrap_up`. |
| `stephen-capture` | "add a task", "log a bug", "idea: ..." | Files a sentence as a task, bug or spark in the right project and track, with Done-when checks. |
| `stephen-triage-ideas` | "triage ideas" | One spark at a time: explore, fold into a project, keep, or let go. |
| `stephen-plan-day` | "plan my day" | Proposes at most 3 Must and 3 Stretch from carry-overs, needs-you and ready work; saves what you agree to. |
| `stephen-weekly-review` | "weekly review" | Every project once: shipped, stalled, milestones, and next week's focus. |
| `stephen-milestone` | "plan 2.0", "are we on track", "close the milestone" | Sets what done looks like and which tasks are in, says whether the date holds, or closes it and places what is left. |
| `stephen-whats-changed` | "what changed since Monday", "who changed this" | Reads the history and retells it: finished, moved, new, decisions, and what waits on you. |
| `stephen-needs-you` | "what do you need from me" | Walks the needs-you queue one place at a time and records what you did. |
| `stephen-verify-task` | "verify PIVO-12", "is it done" | Checks each Done-when against evidence it actually saw, then moves it to Done or reports what's missing. |
| `stephen-shelve-project` | "pause X", "kill X", "X is done" | Pause, abandon, retire or ship with a reason and a handoff note. |
| `stephen-revive-project` | "pick X back up" | Catches you up on a shelved project and brings it back. |
| `stephen-new-project` | "new project", "start tracking X" | Interviews you for a brief, rules, places, tracks and first tasks. |

House rules every skill follows: read first, ask, then write (stage changes, drops and plan replacements wait for
your answer); one question at a time; evidence is something the agent actually saw; never delete unless you ask;
never write secrets into Stephen.

### Install the skills

Stephen's website serves them at the standard Agent Skills address, so the usual installer works (needs Node.js). It asks
which skills and which agents:

```sh
npx skills add https://stephen.cloud
```

Every skill for Claude Code in every project, no questions:

```sh
npx skills add https://stephen.cloud --skill '*' -a claude-code -g -y
```

Leave out `-g` to install into the current repo only. `npx skills update` fetches newer versions.

| URL | What it is |
| --- | --- |
| `https://stephen.cloud/.well-known/agent-skills/index.json` | Every skill with its description, URL and digest ([discovery format 0.2.0](https://schemas.agentskills.io/discovery/0.2.0/schema.json)) |
| `https://stephen.cloud/.well-known/agent-skills/<name>/SKILL.md` | One skill, as plain Markdown |

Without Node.js, download one by hand:

```sh
curl -fsSL --create-dirs -o ~/.claude/skills/stephen-standup/SKILL.md \
  https://stephen.cloud/.well-known/agent-skills/stephen-standup/SKILL.md
```

Codex CLI, Windsurf and most other [Agent Skills](https://agentskills.io) readers use `~/.agents/skills/` (or a
repo's `.agents/skills/`) instead of `~/.claude/skills/`. From a clone of the repo you can also link the folder, so
`git pull` keeps the skills current:

```sh
for d in "$PWD"/skills/stephen-*; do ln -sfn "$d" ~/.claude/skills/"$(basename "$d")"; done
```

Start a new session afterwards, then say "run my standup", or call the skill by name: `/stephen-standup` in Claude
Code, `$stephen-standup` in Codex.

Agents without skill support can still use Stephen: the server's own instructions (sent at `initialize`) describe
the checkin → start → log → verify → wrap_up loop, and the MCP prompts cover the routines. You can also paste a
`SKILL.md` body into the agent's rules file (`AGENTS.md`, `GEMINI.md`, `.cursor/rules`, `.windsurfrules`,
`.clinerules`).

## A typical day

**Morning, in any agent.** "Run my standup." The agent calls `standup`, then asks you, one item at a time:
the two steps waiting on you on the Mac, a task stuck in Verify, a project idle 16 days ("revive, pause or
abandon?"), a paused project whose wake date came. Nothing changes until you answer. Then "plan my day": it proposes
Must and Stretch (yesterday's unfinished items first, with how many days they've slipped) and saves what you agree
to with `plan_day`.

**Start a session in a repo.** The agent runs `checkin` with the git remote, path, branch and device. Stephen answers
with the project's brief and rules (which the agent follows), what needs you there, where the last session stopped, and ready work. You agree on a
task; the agent calls `start`.

**While it works.** The agent calls `log` at milestones (did, found, next), `link` for each PR or commit,
`artifact` for builds and deployed sites, and `capture` for anything out of scope it notices, rather than doing it.
A step only you can do ("sign the build in Xcode on the Mac", "approve in the App Store console", "decide: SQLite or
Postgres?") goes to `needs_you` with where it happens, and the agent moves on to something else.

**Clearing your queue.** On the Mac later, "what do you need from me here?" walks only the Mac steps. Say done,
skip or not needed for each; the agent records it so the next session can continue. Or answer on Home yourself, with one
click: the next session sees what you said.

**Finishing work.** The agent calls `verify` with evidence for each Done-when check: the passing test run, the merged
PR, the page it opened. If every check has evidence it moves the task to Done; otherwise it stays in Verify for you to look
at. "Done" without evidence comes back with a warning that the agent passes on.

**End of session.** "Wrap up." The agent logs what's left, links everything, lists needs-you steps, proposes
tomorrow's Must and Stretch, and calls `wrap_up` with a summary and cost. The session shows on the project page with
everything it touched.

**After a break.** "What changed on this project since Monday?" The agent calls `changes` and tells you what was finished,
added and decided, by whom, and what has waited for you since when.

**Weekly.** "Weekly review" goes project by project. "Triage ideas" clears the Spark inbox. Projects you stop
caring about get shelved with a reason, so future you knows why.
