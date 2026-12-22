import { For } from "solid-js";
import { CopyBlock } from "../app/bits";

/**
 * Docs sections about agents: access, per-client install, tools, skills and a
 * typical day. Mirrors docs/agents.md in the repo; keep the two in step.
 */

const SKILLS_URL = "https://github.com/cloudy-native/relay-the-work-organizer/tree/main/skills";
/** Where web/skillsPlugin.ts publishes them. */
const SKILLS_PATH = "/.well-known/agent-skills";

export const AGENT_TOC: [string, string][] = [
  ["d-access", "Tokens and access"],
  ["d-agents", "Connect an agent"],
  ["d-tools", "MCP tools"],
  ["d-skills", "Agent skills"],
  ["d-day", "A typical day"],
  ["d-trouble", "Troubleshooting"],
];

const READ_TOOLS = ["whats_next", "get", "search", "where", "standup", "projects"];

const MCP_TOOLS: [string, string][] = [
  ["checkin", "Start of every session: finds the project by git remote, then path, and returns its brief, rules, places, how you work, what needs you, Doing and ready tasks, and today's plan. Pass ephemeral: true in a cloud sandbox or CI."],
  ["whats_next", "Ready tasks, ranked: today's plan first, then priority and your order."],
  ["get / search / projects", "One task in full; find tasks; list projects by stage."],
  ["standup", "How you work, needs-you steps by place, tasks to verify, idle and waking projects, with a recommendation for each stale one."],
  ["where", "Where a project's work lives, and whether this device can reach it."],
  ["capture", "A task or bug from one sentence (with Done-when checks), or a new idea (kind spark)."],
  ["start / log / link", "Take a task, write did / found / next to its work log, attach PRs, commits, docs and deploys."],
  ["needs_you", "Hand a step to you, and say where it has to happen: a device, an account, or Decide."],
  ["verify / done / drop", "Close work against its Done-when checks with evidence, or let it go with a reason."],
  ["update / block", "Edit a task (title, priority, track, milestone, checks, status, rank); record what blocks what."],
  ["plan_day", "Read today's Must and Stretch with carry-over counts, or replace them."],
  ["project_stage / project_update", "Move a project through its life; edit its brief, rules, badge and idle window."],
  ["track_add / milestone_add / merge_projects", "Add a track or dated milestone; fold one project into another."],
  ["place_add / artifact", "Where the work lives on each device; outputs worth finding again."],
  ["unlink / place_remove / artifact_remove", "Take back a link, a place (or one device's path) or an artifact."],
  ["delete_task / delete_project", "Remove mistakes for good. The key must be typed back, and only a spark, abandoned or retired project can go."],
  ["wrap_up", "End the session with a summary and cost, and optionally propose tomorrow's plan."],
];

const AGENT_SKILLS: [string, string, string][] = [
  ["pivot-standup", "“run my standup”", "Gathers what needs you, what's in Verify, stale and waking projects, then asks before it changes anything."],
  ["pivot-checkin", "“check in”", "Checks in with remote, path, branch and device, follows the project's rules, picks a task with you."],
  ["pivot-wrap-up", "“wrap up”", "Logs, links, records artifacts and needs-you steps, proposes tomorrow, ends the session."],
  ["pivot-capture", "“add a task”, “idea: …”", "A sentence becomes a task, bug or idea in the right project, with Done-when checks."],
  ["pivot-triage-ideas", "“triage ideas”", "One idea at a time: explore, fold into a project, keep or let go."],
  ["pivot-plan-day", "“plan my day”", "Proposes at most 3 Must and 3 Stretch, then saves what you agree to."],
  ["pivot-weekly-review", "“weekly review”", "Every project once: shipped, stalled, milestones, next week's focus."],
  ["pivot-needs-you", "“what do you need from me”", "Clears the steps waiting on you, one place at a time."],
  ["pivot-verify-task", "“verify PIVO-12”", "Closes a task against its Done-when checks with evidence the agent actually saw."],
  ["pivot-shelve-project", "“pause X”, “X is done”", "Pause, abandon, retire or ship a project with a reason and a trail."],
  ["pivot-revive-project", "“pick X back up”", "Catches you up on a shelved project and brings it back."],
  ["pivot-new-project", "“new project”", "Interviews you for a brief, rules, places, tracks and first tasks."],
];

type Client = { name: string; where: string; code: string; note?: string };

function clients(url: string): Client[] {
  const json = (o: unknown) => JSON.stringify(o, null, 2);
  return [
    {
      name: "Claude Code",
      where: "Run in a terminal. --scope user makes it available in every repo on this machine.",
      code: `claude mcp add --transport http --scope user pivot ${url} \\\n  --header "Authorization: Bearer pvt_..."`,
      note: "Check with claude mcp list, or /mcp in a session. Then install the skills below.",
    },
    {
      name: "claude.ai (web, mobile, Claude Desktop)",
      where:
        "Customize → Connectors → Add custom connector. Use this URL, set Authentication to No sign-in, and under Request headers choose authorization with this value:",
      code: `${url}\nBearer pvt_...`,
      note: "Request headers is in beta and not on every account. If you don't see it, use Claude Code or the bridge below.",
    },
    {
      name: "Claude Desktop without request headers",
      where: "Bridge with mcp-remote (needs Node.js). Settings → Developer → Edit Config:",
      code: json({
        mcpServers: {
          pivot: {
            command: "npx",
            args: ["-y", "mcp-remote", url, "--transport", "http-only", "--header", "Authorization:${PIVOT_AUTH}"],
            env: { PIVOT_AUTH: "Bearer pvt_..." },
          },
        },
      }),
      note: "No space after “Authorization:” on purpose (Windows mangles spaces in args). Restart Claude Desktop.",
    },
    {
      name: "Cursor",
      where: "~/.cursor/mcp.json (every project) or .cursor/mcp.json (one project):",
      code: json({ mcpServers: { pivot: { url, headers: { Authorization: "Bearer ${env:PIVOT_TOKEN}" } } } }),
      note: "Set PIVOT_TOKEN in your shell profile, then enable the server in Cursor Settings → MCP.",
    },
    {
      name: "VS Code (Copilot)",
      where: ".vscode/mcp.json, or MCP: Open User Configuration. VS Code asks for the token once and stores it:",
      code: json({
        inputs: [{ type: "promptString", id: "pivot-token", description: "Pivot access token (pvt_...)", password: true }],
        servers: { pivot: { type: "http", url, headers: { Authorization: "Bearer ${input:pivot-token}" } } },
      }),
      note: "For the Copilot CLI or coding agent, use ~/.copilot/mcp-config.json or .mcp.json with mcpServers and \"Bearer ${PIVOT_TOKEN}\".",
    },
    {
      name: "Windsurf",
      where: "Cascade → MCP servers → Open MCP config file (mcp_config.json):",
      code: json({ mcpServers: { pivot: { serverUrl: url, headers: { Authorization: "Bearer ${env:PIVOT_TOKEN}" } } } }),
      note: "Press Refresh in the MCP panel.",
    },
    {
      name: "Codex CLI",
      where: "~/.codex/config.toml. Codex reads the token from the variable you name:",
      code: `[mcp_servers.pivot]\nurl = "${url}"\nbearer_token_env_var = "PIVOT_TOKEN"`,
      note: "Check with codex mcp list.",
    },
    {
      name: "Gemini CLI",
      where: "Run in a terminal:",
      code: `gemini mcp add --scope user --transport http \\\n  --header "Authorization: Bearer pvt_..." pivot ${url}`,
      note: "By hand: ~/.gemini/settings.json with httpUrl (not url, which means the older SSE transport) and headers.",
    },
    {
      name: "Cline",
      where: "MCP Servers → Configure MCP Servers (cline_mcp_settings.json). type must be streamableHttp:",
      code: json({
        mcpServers: {
          pivot: {
            type: "streamableHttp",
            url,
            headers: { Authorization: "Bearer pvt_..." },
            disabled: false,
            autoApprove: READ_TOOLS,
          },
        },
      }),
      note: "autoApprove lists the read-only tools, so Cline only asks before writes.",
    },
    {
      name: "Anything else",
      where: "Most clients take this shape (some name the type http, streamable-http or streamableHttp):",
      code: json({ mcpServers: { pivot: { type: "http", url, headers: { Authorization: "Bearer pvt_..." } } } }),
      note: "A client that only runs local (stdio) servers can use the mcp-remote bridge shown for Claude Desktop.",
    },
    {
      name: "curl",
      where: "To check a token or script it. Keep the session id from initialize and send it back:",
      code: [
        `P=${url}; AUTH="Authorization: Bearer $PIVOT_TOKEN"; J="Content-Type: application/json"`,
        `SID=$(curl -si "$P" -H "$AUTH" -H "$J" -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}' | tr -d '\\r')`,
        `curl -s "$P" -H "$AUTH" -H "$J" -H "Mcp-Session-Id: $SID" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"standup","arguments":{}}}'`,
        `curl -s -X DELETE "$P" -H "$AUTH" -H "Mcp-Session-Id: $SID"`,
      ].join("\n"),
    },
  ];
}

function Rows(props: { rows: string[][] }) {
  return (
    <table class="wrap">
      <tbody>
        <For each={props.rows}>
          {(r) => (
            <tr>
              <For each={r}>{(c, i) => <td>{i() === 0 ? <code>{c}</code> : c}</td>}</For>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
}

export function AgentDocs(props: { url: string }) {
  const site = () => props.url.replace(/\/mcp$/, "");
  return (
    <>
      <h2 id="d-access">Tokens and access</h2>
      <ul>
        <li>
          <b>Endpoint</b>: <code>{props.url}</code>. MCP Streamable HTTP: one JSON-RPC message per <code>POST</code>,
          JSON replies, no server-sent stream.
        </li>
        <li>
          <b>Token</b>: <i>Settings → Connect an agent (MCP)</i>. Name it after the agent and machine, pick a scope, copy
          it (it's shown once). Send it as <code>Authorization: Bearer pvt_…</code>. One token per agent, so you can
          revoke one alone.
        </li>
        <li>
          <b>Read and write</b> tokens can use every tool. <b>Read only</b> tokens get{" "}
          {READ_TOOLS.map((t, i) => (
            <>
              {i ? ", " : ""}
              <code>{t}</code>
            </>
          ))}
          , resources and prompts; anything else (including <code>checkin</code>) answers “this access token is
          read-only”.
        </li>
        <li>
          <b>Sessions</b>: with a write token, <code>initialize</code> opens a Pivot session and returns its id in the{" "}
          <code>Mcp-Session-Id</code> header. MCP clients send it back on every call, which ties log entries, links and
          artifacts to the session; <code>wrap_up</code> closes it. Scripts must copy the header themselves.
        </li>
        <li>
          <b>No OAuth yet</b>: a client has to be able to send a fixed header. claude.ai connectors can, where their{" "}
          <i>Request headers</i> option is available (see below).
        </li>
      </ul>

      <h2 id="d-agents">Connect an agent</h2>
      <p>
        Name the server <code>pivot</code>; the skills refer to it by that name. Where a client reads environment
        variables, put <code>export PIVOT_TOKEN=pvt_…</code> in your shell profile instead of pasting the token into a
        file.
      </p>
      <For each={clients(props.url)}>
        {(c) => (
          <details>
            <summary>{c.name}</summary>
            <p>{c.where}</p>
            <CopyBlock text={c.code} label="Copy" />
            {c.note && <p>{c.note}</p>}
          </details>
        )}
      </For>
      <p>
        Then register the repo as a place on the project (or let the agent's first <code>checkin</code> do it), so
        sessions find the right project.
      </p>

      <h2 id="d-tools">MCP tools</h2>
      <p>
        Tools are verbs, so an agent never needs field names or status ids. Tasks go by key (<code>PIVO-12</code>),
        projects by key or name. The server also offers resources (<code>pivot://today</code>,{" "}
        <code>pivot://needs-you</code>, <code>pivot://project/KEY/brief</code>, <code>/rules</code>,{" "}
        <code>/places</code>) and prompts (<code>standup</code>, <code>plan-my-day</code>, <code>wrap-up</code>,{" "}
        <code>triage-ideas</code>, <code>revive-project</code>; in Claude Code, <code>/mcp__pivot__standup</code>).
      </p>
      <Rows rows={MCP_TOOLS} />

      <h2 id="d-skills">Agent skills</h2>
      <p>
        Twelve skills in the open Agent Skills format teach an agent Pivot's routines. They live in the repo's{" "}
        <a href={SKILLS_URL}>skills folder</a> and are served here. The agent picks one up when your words match, or you call it by name (
        <code>/pivot-standup</code> in Claude Code, <code>$pivot-standup</code> in Codex). Each one reads first, asks
        you one question at a time, and changes a stage, drops a task or replaces your plan only after you answer.
      </p>
      <p>
        Install them from this site. The installer asks which skills and which agents (Claude Code, Codex, Cursor and
        others), and needs Node.js:
      </p>
      <CopyBlock text={`npx skills add ${site()}`} label="Copy command" />
      <p>
        All of them for Claude Code, in every project: add <code>--skill '*' -a claude-code -g</code>. Update later with{" "}
        <code>npx skills update</code>. Without Node.js, save any skill below as{" "}
        <code>~/.claude/skills/&lt;name&gt;/SKILL.md</code>. Start a new session afterwards.
      </p>
      <p>
        The list for tools is <a href={`${SKILLS_PATH}/index.json`}>{SKILLS_PATH}/index.json</a>, the standard Agent
        Skills address.
      </p>
      <table class="wrap">
        <tbody>
          <For each={AGENT_SKILLS}>
            {([name, say, what]) => (
              <tr>
                <td>
                  <a href={`${SKILLS_PATH}/${name}/SKILL.md`}>
                    <code>{name}</code>
                  </a>
                </td>
                <td>{say}</td>
                <td>{what}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>

      <h2 id="d-day">A typical day</h2>
      <ol>
        <li>
          <b>Morning</b>: “run my standup”. The agent shows what needs you and where, what's waiting in Verify, and
          projects gone quiet, and asks about each (“revive, pause or abandon?”). Then “plan my day” proposes Must and
          Stretch, carried items first.
        </li>
        <li>
          <b>Session start</b>: in a repo the agent calls <code>checkin</code>, reads the brief, the rules and how you work, agrees a task
          with you and calls <code>start</code>.
        </li>
        <li>
          <b>While it works</b>: <code>log</code> at milestones, <code>link</code> each PR and commit,{" "}
          <code>artifact</code> for builds and sites, <code>capture</code> for anything out of scope. Steps only you can
          do go to <code>needs_you</code> with a place (“on the Mac”, “App Store console”, “Decide”), and the agent
          moves on.
        </li>
        <li>
          <b>Your queue</b>: at the Mac, “what do you need from me here?” walks only the Mac steps and records what you
          did.
        </li>
        <li>
          <b>Closing</b>: <code>verify</code> with evidence for each Done-when check (a test run, a merged PR, a page it
          opened). All checks met closes the task; otherwise it waits in Verify for you.
        </li>
        <li>
          <b>Wrap up</b>: the agent logs what's left, links everything, proposes tomorrow and calls <code>wrap_up</code>{" "}
          with a summary and cost.
        </li>
        <li>
          <b>Weekly</b>: “weekly review” and “triage ideas”. Shelve what you've stopped caring about, with a reason.
        </li>
      </ol>

      <h2 id="d-trouble">Troubleshooting</h2>
      <table class="wrap">
        <tbody>
          <For
            each={[
              ["401 unknown or revoked token", "Check for a stray space or newline; create a new token if it was revoked."],
              ["“this access token is read-only”", "That tool needs a Read and write token."],
              ["Agent can't find the project", "Add the repo's git remote or path as a place, or pass project to checkin."],
              ["Work isn't tied to a session", "The client isn't sending Mcp-Session-Id, or the token is read-only."],
              ["Client talks SSE, or gets 405", "Choose Streamable HTTP: type http, httpUrl in Gemini, streamableHttp in Cline."],
              ["Client wants to sign in with OAuth", "It can't send a static header; use the mcp-remote bridge."],
              ["Skills don't show up", "Start a new session; each pivot-* folder must sit directly in the skills folder."],
            ]}
          >
            {([a, b]) => (
              <tr>
                <td>{a}</td>
                <td>{b}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <p>
        The same guide, with more detail, is <code>docs/agents.md</code> in the repo.
      </p>
    </>
  );
}
