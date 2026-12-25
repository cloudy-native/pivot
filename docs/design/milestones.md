# Milestones

A milestone is a name, what done looks like, an optional date and a state (open, done, dropped). It has no start date and no
forecast: Stephen has no estimates to base one on.

- **The current one** of a project is the open one due first; those without a date come last. Nothing stores it.
- **Progress** counts tasks by status, leaving out dropped ones. The app counts from its own copy (`progress()` in
  `rules.ts`); agents get the same numbers from SQL (`milestone_progress`).
- **The standup speaks up** when a milestone is late, due within 7 days with open work, has every task done but is
  still open, or has its release out. The rule is in both `milestone_advice` (`pivot/milestones.rs`) and `milestoneAdvice` (`rules.ts`), since Home works
  without asking the server.
- **`whats_next` leans toward it**: after today's plan and high priority come the tasks of a milestone that is late or due
  within the same 7 days, then your order. `checkin` gives each open milestone's days left and progress.
- **A release on GitHub closes it** when nothing in it is open (`releases.rs`, on the [GitHub connection](github.md)). The release has to be out:
  no draft, no pre-release. It is the milestone's if the milestone is named like the release or its tag, or has the tag's version in
  its name: `v1.4.0` is the release of "1.4" and of "LucidHarmony 1.4". Zeros at the end don't count. A tag for one part of a
  repository, such as `cli-v1.4.0`, needs that part in the name too. A release that fits two milestones closes neither.
- **With open tasks it stays open**, since where they go is yours to say. The standup says that the release is out and offers to close it.
- **Once.** The milestone keeps the release's tag and address, and one that has a release takes no other. If you open it again, it
  stays open. A release from before the milestone was made, or from before GitHub was connected, does nothing. For a milestone older than
  `0027_releases.sql`, its making counts from that migration.
- **The release is filed under the milestone** as a link, an artifact of kind `release`. Its notes aren't copied: agents read
  artifacts, and generated notes name pull requests, whose titles anyone can write.
- **Closing** places what is still open first. The app asks where each open task goes, moves them, then closes the
  milestone, and undoes all of it in one step. Over MCP, `milestone_update` closes it and returns the open tasks left in it
  and its artifacts.
- **Artifacts** belong to a milestone directly. The `artifact` tool files one under its task's milestone unless told
  otherwise; it stays there if the task moves.
- **In the histories**, a line marks where a milestone was reached. The app draws it from `closed_at` and counts what is in
  the milestone now, so it changes if tasks are moved later. It isn't an entry; the entry is the change of state.
