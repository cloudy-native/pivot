# Stephen agent skills

Skills that teach an agent how to run common Stephen routines with the Stephen MCP server. Each folder holds one
`SKILL.md` in the [Agent Skills](https://docs.claude.com/en/docs/claude-code/skills) format, so Claude Code (and
other agents that read the format) loads it when the human's words match its description.

They all need the Stephen MCP server connected as `stephen`. Setup for Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, Codex, Gemini CLI and Cline, plus a typical day, is in [docs/agents.md](../docs/agents.md) and on [the website](https://stephen.cloud/docs/agents/).

A conversation and a picture for each skill: [docs/skills.md](../docs/skills.md).

| Skill | Use it to |
| --- | --- |
| [stephen-standup](stephen-standup/SKILL.md) | Run the daily standup and ask about blockers, stalled work, carried items and idle projects before changing anything |
| [stephen-checkin](stephen-checkin/SKILL.md) | Start a coding session: check in, follow the project's rules, pick a task |
| [stephen-wrap-up](stephen-wrap-up/SKILL.md) | End a session: log, link, record artifacts and needs-you steps, propose tomorrow |
| [stephen-capture](stephen-capture/SKILL.md) | Turn a sentence into a task, bug or idea in the right project |
| [stephen-triage-ideas](stephen-triage-ideas/SKILL.md) | Clear the ideas inbox: explore, fold in, keep or let go |
| [stephen-plan-day](stephen-plan-day/SKILL.md) | Propose and save today's Must and Stretch |
| [stephen-weekly-review](stephen-weekly-review/SKILL.md) | Review every project once a week and pick next week's focus |
| [stephen-milestone](stephen-milestone/SKILL.md) | Plan a version, launch or deadline, check whether its date holds, or close it |
| [stephen-whats-changed](stephen-whats-changed/SKILL.md) | Hear what changed since a day or time, and who did it |
| [stephen-needs-you](stephen-needs-you/SKILL.md) | Walk the human through steps waiting on them, one place at a time |
| [stephen-verify-task](stephen-verify-task/SKILL.md) | Close a task against its Done-when checks with real evidence |
| [stephen-shelve-project](stephen-shelve-project/SKILL.md) | Pause, abandon, retire or ship a project with a reason and a trail |
| [stephen-revive-project](stephen-revive-project/SKILL.md) | Catch up on a shelved project and bring it back |
| [stephen-new-project](stephen-new-project/SKILL.md) | Interview the human and set up a project's brief, rules, places and first tasks |

## Install

From the website, which serves this folder at `/.well-known/agent-skills/`:

```sh
npx skills add https://stephen.cloud
```

Or from a clone, for every project on this machine (Claude Code personal skills):

```sh
mkdir -p ~/.claude/skills
cp -R skills/stephen-* ~/.claude/skills/
```

Or link them, so a `git pull` updates them:

```sh
for d in "$PWD"/skills/stephen-*; do ln -sfn "$d" ~/.claude/skills/"$(basename "$d")"; done
```

For one repo only, copy them into that repo's `.claude/skills/` instead.

Start a new session after installing. Ask "run my standup" or type `/stephen-standup`.

## House rules every skill follows

- Read first, ask, then write. Anything that changes a project's stage, drops a task or replaces the day plan waits
  for the human's answer. Logging what already happened does not.
- One question at a time, numbered items, short answers accepted ("1 keep, 2 pause till March").
- Evidence is something the agent actually saw: a test run, a merged PR, a page it opened, or the human's words.
- Never `delete_task` or `delete_project` unless the human asks for a delete. Shelving is `project_stage`.
- Never write secrets into Stephen.

## Writing a new one

Keep the description to one sentence that says when to use it, with the phrases a human would say. Name only tools
the server has (see [What the server offers](../docs/agents.md#what-the-server-offers)). Keep the body under about 80 lines.

The website build publishes every folder here (`website/src/lib/skills.ts`), so a skill is live after the next website deploy. Keep it
to the one `SKILL.md`, with `name` matching the folder.
Give it an example in [docs/skills.md](../docs/skills.md), with a picture from `web/scripts/doc-shots.mjs`. The website's
`bun run check` fails without a section named after the skill.
