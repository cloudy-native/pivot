# How fast Stephen is

The times on the website's home page, how they were taken, and what is slower. Measured on December 24, 2026 on a live
install in daily use, on the smallest database Stephen runs on.

| What | On screen: median | Slowest | Saved or loaded: median | Slowest | Runs |
| --- | --- | --- | --- | --- | --- |
| Add a task | 6.4 ms | 19.7 ms | 809 ms | 999 ms | 20 |
| Change a task's status | 5.3 ms | 21 ms | 512 ms | 938 ms | 20 |
| Open a task | 15.3 ms | 30.1 ms | 486 ms (its notes and history) | 961 ms | 20 |
| Find a task in the command bar | 3.2 ms | 15.6 ms | Nothing to load | | 20 |
| Switch from the list to the board | 11.8 ms | 17.4 ms | Nothing to load | | 10 |
| Switch from the board to the list | 12.7 ms | 15.2 ms | Nothing to load | | 10 |
| See a change made in another tab | 3.6 s | 4.6 s | | | 11 |

- **The screen doesn't wait for the database.** The app shows a change at once and saves it behind you
  ([a change from the app](design/app.md#a-change-from-the-app)), so the first column is the app alone. If a save fails, the
  change is taken back and you are told.
- **A change from elsewhere is the slow one.** The tab is told that something changed, then reads the whole workspace again.
  Of the 3.6 seconds, about 2 passed before that read began, about 1 was the read, and half a second was reading today's
  plan after it.

## The database

Aurora Serverless v2 with PostgreSQL, set to `nano`: from 0 to 1 ACU, about 2 GB of memory. AWS accepts no maximum below
[1 ACU](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-administration.html), so it is
the smallest Aurora Serverless size. It is not the smallest database AWS sells: Amazon RDS has
[instances with 1 GB](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.DBInstanceClass.Summary.html).

## How it was measured

- **Where:** the app in the Claude desktop app's browser (Chrome 156) on a Mac, against a stack in AWS's Bangkok region, over
  an ordinary connection we didn't measure. The workspace held about 20 projects; its whole state is 168 kB compressed.
- **What:** a project with 20 tasks, made for this and deleted afterwards. A script pressed the keys and clicked, one change
  after another, each once the last was saved.
- **On screen** runs from the browser's own time for the key press, click or input to the end of the first frame that shows
  the change. The display then adds its own delay, which a web page can't see: up to 17 ms at 60 Hz.
- **Saved or loaded** runs from the same moment until the server's answer has arrived: network, Lambda and database together.
- **Another tab:** two tabs in one browser, from the key press in one to the frame in the other.
- [The pictures](#what-it-looked-like) are from the same session, cropped.

| Not measured | |
| --- | --- |
| Waking a paused database | It was awake. Waking adds about 15 seconds to the first load, or to a save |
| An agent's call over MCP | Our agent's connection doesn't show the time of a single call |
| Phones, slower computers, Safari and Firefox | |
| Many people at once | See [the load test](load-test.md) |

## What it looked like

| | |
| --- | --- |
| Add a task: before | ![The new task is typed in the box under the list](images/speed-add-before.webp) |
| 6.4 ms later | ![The task is in the list as HR-21, Ready](images/speed-add-after.webp) |
| Start working on it: before | ![The first task in the list is Ready](images/speed-status-before.webp) |
| 5.3 ms later | ![The first task in the list is Doing](images/speed-status-after.webp) |
| Switch to the board, 11.8 ms | ![The same tasks as cards on a board, one column for each status](images/speed-board.webp) |
| Find a task, 3.2 ms | ![Typing gull finds the task Find a second gull](images/speed-find.webp) |

## Take them again

`web/scripts/speed-probe.mjs` does the timing and explains how to use it: paste it into the console of a signed-in tab. If the
numbers change, change them here, with new pictures (`docs/images/speed-*.webp`), and in `website/src/pages/index.astro`
together.
