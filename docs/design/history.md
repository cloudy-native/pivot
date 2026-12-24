# History and export

## History

Every change leaves an entry in the `changes` table: what it was, when, who did it, and the values before and after. The app's
**History** views, the MCP `changes` tool and exports all read it (`services/db/src/changes.rs`).

- **Triggers write it** (`0013_changes.sql`), in the transaction that makes the change. A write path can't forget it, and a
  change that is rolled back leaves nothing. A new table people or agents write to needs a trigger there.
- **Who** comes from the transaction. `Db::begin_as` takes the caller and sets the member, the token and the MCP session for the
  triggers to read. `begin_ws`, for work nobody asked for, records "system", and `begin_github` records "github".
- **Append only.** The request role may add and read entries, not edit or delete them.
- **It outlives what it describes.** An entry holds names, not only ids, and no foreign key to the project or task. Deleting a
  task leaves its history, text included, until the workspace itself goes.
- **One entry for one act.** Deleting a project is one entry, not one per task in it. A Jira import is one entry
  (`Db::begin_bulk` turns the triggers off, and `changes::imported` adds the line). Demo projects leave none when they are added.
- **When a milestone was reached** is on the milestone itself (`closed_at`, set by a trigger when it leaves Open), so a view
  doesn't have to search the history for it.
- **Not recorded**: reordering, Today, your own preferences, the Jira and GitHub connections, how pull requests stand, and reading.

`changes` over MCP returns the net effect on each task rather than every step, so "what changed since Monday" fits in an
agent's context. "Monday" and "3d" are read in SQL (`history_time`), in the member's time zone.

### By session

The same entries, told by who sat down to do what (`services/db/src/sessions.rs`, `0015_sessions.sql`). `GET /api/history`
returns it a page at a time for the app, and `changes` nests it under `sessions`.

- **An item is a session**, with its changes, or a run of changes made outside one: the person's in the app, or an import's.
  A run ends after 30 quiet minutes.
- **State** is worked out when read: `wrapped` if it left a summary, `running` if it was heard from in the last hour, else
  `stopped`. A session that changed nothing and left no summary is left out: clients open one each time they connect.
- **Sessions from before history was kept** have a summary and no changes.
- **Waits** run from the moment a task goes to Needs you until its next change of status. A task that was there before
  history was kept has waited since its last update at least.
- **`by` and `kind`** filter the entries first (`made_by` and `change_is` in SQL), and the items are what is left. The counts
  in `summary` use the same functions, so a count and its filter can't disagree.
- **Last looked** is when the person last had History open (`POST /api/history/seen`, on opening and leaving it). Coming back
  within 30 minutes is the same visit, so a reload doesn't empty "since you last looked". It isn't a change: nothing is
  recorded and no other tab is told.
- **The app** draws it as the river (`web/src/app/River.tsx`; the words and lanes are plain functions in
  `web/src/data/river.ts`). The sentence on top is made from the counts, with no AI, and pressing a count asks the API for that
  `kind`. The page sends back the moment it began counting from (`looked`), so a long visit doesn't start over when a live
  update arrives. Project **History** tabs and a task's own history list the entries one by one.
- **Home** asks the same endpoint for sessions only (`agents=true`) since yesterday, and shows each with its tasks and cost
  (`web/src/app/Recent.tsx`). It asks again only when something was saved, so an idle tab stays quiet.
- **Cost** (`GET /api/costs`) sums what sessions reported to `wrap_up`, by project and by the week they started in, in the
  member's time zone. It counts the sessions that reported and all that did something, because a sum without that would
  look complete. There is no cost per task: a session touches several tasks and reports one number.
- **Agent names** are shown without the version that clients send ("claude-code 2.1.357" is "Claude Code"). The table keeps
  what was sent.

## Export

`GET /api/export` returns one part (tasks, notes, history and so on) a page at a time, because a Lambda reply is capped. The
browser puts the pages together as JSON or CSV (`web/src/data/export.ts`) and nothing is stored on the way. The parts are a fixed
list with no tokens, Jira credentials or GitHub keys in it. Changes made while an export runs may or may not be in it. There is no MCP
tool for it: a whole project would flood an agent's context.

This is separate from the nightly backup, which holds every workspace and is for restoring.
