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

## Shapes and colours

Two drawings show how work stands, and they share one language: the river in History (`River.tsx`) and the gate on a task
(`Gates.tsx`). Use it for any new one. The drawings in [GitHub, case by case](../github-cases.md) do too (`website/scripts/cases.ts`),
and their "Your tasks" column draws the gate (`website/scripts/case-tasks.ts`), with the task it opens and the one after that.

| Drawn as | Means | River | Gate |
| --- | --- | --- | --- |
| Solid | it happened | a project's lane | what is in: a finished task, a check with evidence |
| Dashed | it is waited for | the project waits for you | what isn't in yet |
| A ring around a full middle | under way | a session that is running | a task in Doing or Verify |
| Hollow | no result | a session that never wrapped up | not started, no evidence |
| Red cross | it failed | | a build that failed |
| Orange (`--wait`) | it waits for you | the lane | a task in Needs you |

Colour never says it alone, except orange, which also has words beside it. In the river the other colours are the projects'; in a gate,
blue is under way and green is in. Each drawing has its key, drawn with the same shapes: above the river,
which can be long, and under the gate.

- **Which gate shows** is worked out in the browser (`web/src/data/gates.ts`), from the blocks and checks in the snapshot. While a task it waits
  for is open or a build hasn't passed, it is the start gate. After that it is the task's own checks. A dropped task counts as in, since it holds nothing up. The snapshot
  keeps the passed builds of open tasks for this.
- **Tasks flow in from elsewhere**, so their lines only join. A task's own checks fork from it and join again.
- **A row has room for four lines.** Past that, what is in shares one, and what failed or waits for you comes first. The open task draws them all.
- The drawing is hidden from screen readers, which get the whole gate in words, the same as the tooltip.

## Rows that line up

A list of tasks on Home (`.tlist`) and the links and artifacts of a task (`.lined`) are each one grid, and every row is a subgrid of it
(`web/src/app/pivot.css`). So a column is as wide as its widest cell in the whole list, and a row without a **→ Done** button keeps
the room for it. **→ Done** (`DoneButton.tsx`) shows on an open task when no check lacks evidence, so also when it has no checks.
On a board card it shows while the mouse or the focus is on the card, and always on a touch screen. Steps under Needs you keep their own answers instead. The title takes what is left. Text that doesn't fit ends in "…" and is whole in its tooltip. In a narrow list, on a phone or
beside another, the title gets a line of its own, up to two lines long.

## Button sizes

A button is only a little taller than the text beside it: 29 px beside normal text, 24 px for a small one in a list. The sizes are set once, at
the top of `web/src/app/app.css`. Up to 600 px wide, everything you tap is at least 44 px high (`pivot.css`). The sign-in page keeps
large buttons, as high as its fields.

## Keyboard and focus

Fields save on leaving them, and a save replaces the stored rows. So a list whose rows hold fields or buttons is keyed by id, or by place
when its rows have none (Done-when checks); keyed by object, it would be drawn again while the focus is on its way to the next field, and
the focus would be lost. `web/src/app/focus.ts` holds the rest: Tab inside dialogs, arrow keys in menus and choices, and returning to a task's row.

## Adding to a task's links

**Links** shows only what is there. The **+** beside it opens a menu (`MenuItems`), and each choice opens only its own fields under the list:
a pull request, another link, a task that blocks this one, a task this one blocks, or a build (only with GitHub connected). The first field gets the focus.
Saving, **Cancel** and Escape close the fields and return the focus to the **+**; a save that fails keeps them open with what was typed.
Opening another task closes them. What the task waits for is listed at the top, under **Before it can start**, so adding it also says so in a toast.

An address says what it is. A link to a pull request becomes a PR, and one to a GitHub Actions run becomes a build to wait for. The page of a
workflow opens the fields for a build, filled in, because it still needs a branch, tag or commit. Without a GitHub connection, or on a finished
task, both stay plain links.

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
  connections only to the app, Cognito and the live-updates socket. Forms may go only to the app and to `github.com`, which
  [connecting GitHub](github.md) needs. That is why the theme script before first paint is
  `web/public/theme.js`, not inline. Styles may be inline, because Solid's templates set style attributes.

## Logo and icons

`logo.ts` holds the logo's shape, a P that turns around a point. The app, the website and the picture shown for shared links
draw it from there. `bun scripts/icons.ts` redraws the favicons and home-screen icons, which are checked in; a deploy of the
app also clears them from CloudFront. The mark is blue with an amber dot, in lighter shades on dark.
