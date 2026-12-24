# Imports

## Jira import

The API puts a job on a queue. The importer reads Jira page by page, saves its place with each page, and queues itself again
before it runs out of time. It can only send `GET`. The README has [the rules and the mapping](../../README.md#import-from-jira-read-only).

## GitHub and Linear import

This is a one-time copy, so it has no job, queue or stored token. The browser asks `POST /api/import/issues` for a page (100 issues),
then for the next until there is none, and sends the token each time. If the tab closes, what came in stays, and importing again
goes on from there.

- **No duplicates.** A task's id is derived from the workspace, the tracker and the issue's id there. `db::tracked` adds only ids
  that aren't here, so it never changes a task that is.
- **Read-only.** The `trackers` crate can send four requests, all reads. Linear's API is GraphQL, where a read is a `POST`, so the two
  queries are constants and what varies goes in their variables ([the test](../../services/trackers/tests/read_only.rs)).
- **Strangers' issues wait.** Anyone can open an issue in a public repository, and agents work on what is Ready. An open issue by
  someone who isn't an owner, member or collaborator lands in Later until you move it.
- **History** gets one entry per page ("100 issues from GitHub (me/app)"), in the same transaction as the tasks.
