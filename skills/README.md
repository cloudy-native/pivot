# Pivot agent skills

Skills that teach an agent how to run common Pivot routines with the Pivot MCP server. Each folder holds one
`SKILL.md` in the [Agent Skills](https://docs.claude.com/en/docs/claude-code/skills) format, so Claude Code (and
other agents that read the format) loads it when the human's words match its description.

They all need the Pivot MCP server connected as `pivot`. Setup for Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, Codex, Gemini CLI and Cline, plus a typical day, is in [docs/agents.md](../docs/agents.md) and on [the website](https://pivot.dinsor.org/docs/agents/).

A conversation and a picture for each skill: [docs/skills.md](../docs/skills.md).

| Skill | Use it to |
| --- | --- |
| [pivot-standup](pivot-standup/SKILL.md) | Run the daily standup and ask about blockers, stalled work, carried items and idle projects before changing anything |
| [pivot-checkin](pivot-checkin/SKILL.md) | Start a coding session: check in, follow the project's rules, pick a task |
| [pivot-wrap-up](pivot-wrap-up/SKILL.md) | End a session: log, link, record artifacts and needs-you steps, propose tomorrow |
| [pivot-capture](pivot-capture/SKILL.md) | Turn a sentence into a task, bug or idea in the right project |
| [pivot-triage-ideas](pivot-triage-ideas/SKILL.md) | Clear the ideas inbox: explore, fold in, keep or let go |
| [pivot-plan-day](pivot-plan-day/SKILL.md) | Propose and save today's Must and Stretch |
| [pivot-weekly-review](pivot-weekly-review/SKILL.md) | Review every project once a week and pick next week's focus |
| [pivot-milestone](pivot-milestone/SKILL.md) | Plan a version, launch or deadline, check whether its date holds, or close it |
| [pivot-whats-changed](pivot-whats-changed/SKILL.md) | Hear what changed since a day or time, and who did it |
| [pivot-needs-you](pivot-needs-you/SKILL.md) | Walk the human through steps waiting on them, one place at a time |
| [pivot-verify-task](pivot-verify-task/SKILL.md) | Close a task against its Done-when checks with real evidence |
| [pivot-shelve-project](pivot-shelve-project/SKILL.md) | Pause, abandon, retire or ship a project with a reason and a trail |
| [pivot-revive-project](pivot-revive-project/SKILL.md) | Catch up on a shelved project and bring it back |
| [pivot-new-project](pivot-new-project/SKILL.md) | Interview the human and set up a project's brief, rules, places and first tasks |

## Install

From the website, which serves this folder at `/.well-known/agent-skills/`:

```sh
npx skills add https://pivot.dinsor.org
```

Or from a clone, for every project on this machine (Claude Code personal skills):

```sh
mkdir -p ~/.claude/skills
cp -R skills/pivot-* ~/.claude/skills/
```

Or link them, so a `git pull` updates them:

```sh
for d in "$PWD"/skills/pivot-*; do ln -sfn "$d" ~/.claude/skills/"$(basename "$d")"; done
```

For one repo only, copy them into that repo's `.claude/skills/` instead.

Start a new session after installing. Ask "run my standup" or type `/pivot-standup`.

## House rules every skill follows

- Read first, ask, then write. Anything that changes a project's stage, drops a task or replaces the day plan waits
  for the human's answer. Logging what already happened does not.
- One question at a time, numbered items, short answers accepted ("1 keep, 2 pause till March").
- Evidence is something the agent actually saw: a test run, a merged PR, a page it opened, or the human's words.
- Never `delete_task` or `delete_project` unless the human asks for a delete. Shelving is `project_stage`.
- Never write secrets into Pivot.

## Writing a new one

Keep the description to one sentence that says when to use it, with the phrases a human would say. Name only tools
the server has (see [What the server offers](../docs/agents.md#what-the-server-offers)). Keep the body under about 80 lines.

The website build publishes every folder here (`website/src/lib/skills.ts`), so a skill is live after the next website deploy. Keep it
to the one `SKILL.md`, with `name` matching the folder.
Give it an example in [docs/skills.md](../docs/skills.md), with a picture from `web/scripts/doc-shots.mjs`. The website's
`bun run check` fails without a section named after the skill.
