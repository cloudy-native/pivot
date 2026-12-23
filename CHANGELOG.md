# Release notes

What changed in each version of Pivot, newest first. Published at [pivot.dinsor.org/releases](https://pivot.dinsor.org/releases/).
New versions are added by [scripts/release.ts](scripts/release.ts) from the "Release notes" section of merged pull requests.

## 1.3.0 (2026-12-23)

- Ask your agent what each session did since Monday, or since you last looked, and it answers from one question, sessions that never wrapped up included.
- Your agents can narrow the history to one agent, to you, or to one kind of change, such as deletes or builds.
- The standup says how long each thing has waited for you.
- Check in, and your agent opens with where the last session stopped.
- Home shows the step an agent needs from you. Answer with one click, or write a reply, and the next session sees it.
- Agents can offer choices when they need a decision.
- Home lists tasks stuck in Doing for 3 days, and the standup offers to verify the ones whose pull requests have merged.
- Agents are no longer handed blocked tasks, and hear when another agent is already on a task.
- Search finds words in notes and work logs, and says how many tasks match.
- Fix a second wrap-up replacing the first session's summary.
- History shows what your agents did across all projects as a river: a lane for each project, a capsule for each session, and a dashed line while something waits for you.
- History starts with a sentence about what happened since you last looked; press a part of it to see only those sessions.
- You can choose the size of your database when you deploy: nano, small or large. Smaller ones switch off sooner and cost less.
- Get a notification when an agent needs you, on every computer or phone you choose, even with Pivot closed. Turn it on in Settings.
- Mute notifications for a project in its Project tab.
- Remove the old working name everywhere
- Every task and screen now has its own address, so you can link to it, bookmark it, reload it, and use Back and Forward.
- Pivot now fits a phone: tasks open full screen and lists show each title and status in full.
- Fix the task status missing from lists on narrow windows.
- Two agents can no longer start the same task: the second one is told which agent has it and must ask you before taking it over.
- Connect GitHub in Settings to see on each task whether its pull requests are open, merged or failing their checks. Pivot only reads and can't change anything on GitHub.
- A pull request with a task's key in its title or branch now links itself to that task.
- A task moves to Verify by itself when its last open pull request merges.
- Needs you now lists the pull requests waiting for you to review or merge.
- Close a task in one click, from Home or its panel, once every Done-when check has evidence.
- Filter a project's tasks by status, priority, milestone and label, in the list and on the board.
- See tasks from every project on one screen with Tasks in the sidebar, starting with what is in Doing.
- Labels now show in lists and on cards, and search finds tasks by label.
- Home now shows what your agents did since yesterday: each session, the tasks it touched and what it cost.
- See what your agent sessions cost, by project and week, under Cost in History.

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
