# Release notes

What changed in each version of Pivot, newest first. Published at [pivot.dinsor.org/releases](https://pivot.dinsor.org/releases/).
New versions are added by [scripts/release.ts](scripts/release.ts) from the "Release notes" section of merged pull requests.

## 1.2.0 (2026-12-23)

- History shows what changed, when, and which person or agent did it, for a task, a project or everything.
- Ask your agent "what changed on this project since Monday?" It answers with the new `changes` tool and the `pivot-whats-changed` skill.
- Export one project or your whole workspace as JSON, or tasks and history as CSV.
- The website has a new home page and these release notes. Settings shows the version you're running.

## 1.1.0 (2026-12-22)

- Connect claude.ai by adding Pivot's address as a connector and signing in. No token to paste.
- Agents' changes appear in open tabs within seconds. New tasks splash in, moved ones fly to their new place.
- Choose a Light, Dark or System theme in Settings.
- Everyone who signs up gets their own private workspace. It starts empty, with demo projects if you want them.
- Agents can set a new task's priority, links and blockers in one `capture` call.
- Dropping a task asks why. Undoing a delete brings back its notes, links and work log.
- Undo asks before it changes a project that isn't on screen.
- Deploy is one stack with one command, on your own domain if you like.
- The website opened at pivot.dinsor.org, with docs, skills to install and a blog.

## 1.0.0 (2026-12-21)

- The first version called Pivot: a tracker for one person's AI-agent projects.
- Projects run from Spark to Shipped, or get paused, abandoned or retired. Tracks, milestones, tasks and bugs sit inside them.
- Agents work through MCP: they check in, start tasks, log what they did, and hand you the steps they can't do.
- Done asks for evidence. Each task can list checks that need proof before it closes.
- Home shows today's plan, what needs you and what's waiting to be verified.
- 12 agent skills cover routines such as the standup, planning the day and wrapping up.
- Import from Jira, which only reads. Update an earlier import or start fresh, and give tasks their project's key.
- Backups go back 35 days, and a nightly export can be restored.
