# Live updates and notifications

## Live updates

A change made by an agent, another tab or an import shows in every open tab within a few seconds, without a reload. The
server only says that something changed. The tab then reads the new state through `/api`, with the same checks as any read.

```mermaid
sequenceDiagram
  participant T as Open tab
  participant A as API Lambda
  participant D as DynamoDB
  participant W as WebSocket API
  T->>A: POST /api/live (signed in)
  A->>D: store ticket (60 s, one use)
  A-->>T: address, ticket, version
  T->>W: connect with ticket
  W->>D: connect Lambda takes the ticket, notes the connection
  Note over A: an agent's write succeeds
  A->>D: add 1 to the workspace's version
  A->>W: send { v, from } to each connection
  W-->>T: { v, from }
  T->>A: fetch the new state
```

- **Tickets** exist because a browser can't send its sign-in with a WebSocket. The API picks the workspace.
- **Versions** count a workspace's changes. A tab also asks for the version when it connects, every 5 minutes, and when it is
  shown again, so a missed message is caught up on.
- **`from`** names the tab that made the change, so it doesn't fetch its own.
- **Hidden tabs** disconnect after a minute.
- **DynamoDB, not Aurora**, holds tickets, connections, versions and each account's workspace (`services/live/src/lib.rs` has
  the keys). An open tab that is only waiting never wakes the database.
- **Failure is harmless.** The write is already saved. Announcing it gets 2 seconds at most, and an error is only logged.
- **A failed read is tried again** after 2, 10 and 30 seconds (`web/src/data/retry.ts`), then waits for the next change or
  check. It never goes on for ever, so it can't keep the database awake.
- **Typing is safe.** New data is merged by id, and a half-typed field keeps its text (`web/src/app/typing.ts`).
- **Changes are shown, not just applied.** If every new or moved task is out of sight, the page scrolls to the latest one
  before it animates (`web/src/app/motion.ts`). It stays put while you type, drag or have a dialog open, and it never leaves
  the view you are in.
- **An open History does the same** (`animateHistory` there): a new entry lands with a splash, and a session that went on
  glows. The page scrolls to it only if you haven't scrolled, pressed or typed for 10 seconds. Until then it keeps your place.
  A task's own history, at the end of its panel, never scrolls the panel.
- **What a page loads by itself is read again** on the same signal (`web/src/app/reread.ts`): the agents and GitHub status in
  Settings, the first steps on Home, "Since yesterday" and Cost. New sessions and agents are pointed out, but never scrolled to.
- **Times move on by themselves.** "5 min so far", "2h ago" and "today" follow a clock in the tab (`web/src/app/clock.ts`), and a session that has
  been quiet for an hour turns into "Didn't wrap up" by the same rule as in SQL. Neither asks the server. The counts in the
  sentence on top come from the server, so they follow with the next change. A tab open since yesterday fetches today's plan
  when you come back to it, not at midnight.
- **A new version of the app** is offered with a Reload button (`web/src/data/build.ts`). The tab reads `/index.html` every 10
  minutes, and when you come back to it, and compares the names of the built files, which change with their content. That is
  one static file from CloudFront: no Lambda, no database.
- **Asking for a refresh** (`refreshNow` in `web/src/app/store.ts`) is the fallback, because an app opened from the home
  screen has no reload button. **Refresh** in the account menu and the command bar does it everywhere. Pulling down does it
  only in an installed app (`web/src/app/pull.ts`); in a browser tab the browser's own gesture stays. It waits for saves on
  their way, then looks for a new version and reloads into it. If there is none, or a field you typed in still has text, it
  reads the data again instead, and shows the Reload button for a new version. It may wake the database, since someone asked,
  and it says so if it fails. Reads run one at a time, so an older answer never replaces a newer one.
- **A pull never competes with scrolling.** It needs one finger, moving down first, in a pane that is at its top. Typing, an
  open dialog, selected text and a long press (dragging) rule it out. The first move decides, because iOS doesn't give up a
  scroll it has started. The disc floats over the pane, so nothing in the pane moves or scrolls inside it.

Every write path has to announce its change. REST does it in one middleware (`services/api/src/live.rs`), MCP after any tool
outside `READ_ONLY`, and the importer after each step. A token's first use is announced too (`authenticate` in `mcp.rs`), so an
agent that just connected shows at once. An open History view reads itself again on the same signal.

Rejected: polling, which would keep Aurora awake at about $0.09 an hour, and server-sent events from Lambda, which bill for as
long as a tab is open.

## Notifications

When an agent hands you a step, each device you turned notifications on for hears within seconds, with Stephen closed or open.
They are standard Web Push: free, with no app, email or chat account to set up.

1. **Turning it on** (Settings) asks the browser for an address at its maker's push service (Google, Mozilla, Apple or
   Microsoft). The API keeps it in the live-updates table, so nothing about devices needs Aurora.
2. **`needs_you`** (or an `update` to that status) saves the step, then encrypts the message for each device and posts it
   (`services/api/src/push.rs`, `services/push`). The agent's call waits 4 seconds at most, and a failure is only logged.
3. **The service worker** (`web/public/sw.js`) shows it. Clicking it opens the task.

- **The push service can't read it.** The message is encrypted for that one browser (RFC 8291). The service sees the address,
  the time, the size and a random task id.
- **No database wake-up.** The agent's own write has it awake already. Without devices, the database isn't asked at all.
- **Muting** is per project (`projects.notify`). Shelved projects are quiet too. Changes you make yourself send nothing.
- **The signing key** (VAPID) is derived from the sealing secret, under its own name. Replacing that secret ends every
  device's notifications until it opens Stephen and signs up again.
- **Only push services are called.** The address comes from the browser, so the server checks it against a fixed list, when it
  is saved and again when sending.
- **Devices are forgotten** when you turn them off or sign out, when the push service says they are gone, or after 180 days
  without opening Stephen there.

Rejected: email, where every new account would have to be verified before it could get one, and Slack, which needs an app
installed per workspace.
