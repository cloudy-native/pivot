# The app

## Addresses in the app

The app is one page, so CloudFront answers any path without a file extension with `index.html`, and the app reads the
path (`web/src/app/store.ts`, *Addresses*, which lists them all). `/t/KEY` opens a task on its project's Tasks tab,
`/p/KEY` a project, and each other screen has a path of its own, such as `/history`. `/github/registered` and
`/github/installed`, where [GitHub](github.md) sends people back, open Settings. Keys match in any case, and a task's old Jira
key still finds it. A bare `/` opens the screen last shown on this device.

Moving to another screen or opening a task adds a browser history entry, which also holds the exact screen, so Back
returns to where a task was opened from. Stepping through tasks with `j` and `k`, and changes that arrive from elsewhere
(a deleted task or project), replace the entry instead. Before sign-in the address stays as it is, so the app opens it
once signed in.

## A change from the app

1. The app applies the change on screen and calls `/api` with the Cognito ID token.
2. API Gateway checks the token. The Lambda finds the workspace from its `sub`.
3. The query runs in a transaction as the role `pivot_app`, confined to that workspace.
4. The other open tabs are told that something changed ([live updates](live-updates.md#live-updates)).

What each step takes on the smallest database is in [How fast Stephen is](../speed.md).

If Aurora is asleep, the API answers 503 and the app shows "Waking Stephen" and tries again. `/mcp` and `/oauth/token`
wait up to about 20 seconds instead, because agents don't retry well.

## Keyboard and focus

Fields save on leaving them, and a save replaces the stored rows. So a list whose rows hold fields or buttons is keyed by id, or by place
when its rows have none (Done-when checks); keyed by object, it would be drawn again while the focus is on its way to the next field, and
the focus would be lost. `web/src/app/focus.ts` holds the rest: Tab inside dialogs, arrow keys in menus and choices, and returning to a task's row.

## Markdown

Descriptions, notes, log entries and steps are stored as they were written and rendered in the browser
(`web/src/data/markdown.ts`). Agents write most of it, sometimes from sources nobody checked, so it counts as untrusted:

- The parser (`marked`) only splits the text up. The page is built from a fixed list of elements and text nodes, never from an
  HTML string, so HTML in a log shows as text.
- Links lead only to `http`, `https` and `mailto` addresses, in a new tab. An image becomes a link, so opening a task fetches
  nothing from elsewhere.
- Code and tables wrap instead of scrolling.
- If any of that ever slips, the app's Content-Security-Policy is the second line (`contentSecurityPolicy` in
  `infra/lib/constructs/web.ts`): script only from the app's own files, no inline script, no plugins or framing, and
  connections only to the app, Cognito and the live-updates socket. That is why the theme script before first paint is
  `web/public/theme.js`, not inline. Styles may be inline, because Solid's templates set style attributes.

## Logo and icons

`logo.ts` holds the logo's shape, a P that turns around a point. The app, the website and the picture shown for shared links
draw it from there. `bun scripts/icons.ts` redraws the favicons and home-screen icons, which are checked in; a deploy of the
app also clears them from CloudFront. The mark is blue with an amber dot, in lighter shades on dark.
