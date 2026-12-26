# The explainer video

"A day with Stephen": two minutes, 1920x1080, captions burned in. [stephen-day.mp4](stephen-day.mp4) is the current
render. It is a draft: no voiceover or music yet.

| File | What it is |
| --- | --- |
| `captions.json` | Every caption with its start and end in seconds. Also the voiceover script. |
| `build.py` | All the scenes: timings, terminals, the GitHub page, camera moves, sound cues. |
| `world.js` | Everything in three.js: clock, tile transitions, coffee, project cards, name tag, controller. |
| `film.css` | Styles for the windows, captions and cursor around the app. |
| `states/` | Pages of the real app, saved with its own CSS. The film animates these, so it looks like the app. |
| `../docs/images/case-merge.svg` | The GitHub drawing after "Now it's done", taken from the docs with the film's own task key. |
| `capture/` | The film's example projects and the script that saves `states/`. |
| `web.sh`, `web/` | Makes, and holds, the smaller copy and the poster that the website's home page shows. |
| `storyboard/` | The storyboard the film was built from. |

## Change it

Needs [Bun](https://bun.sh), Python 3, FFmpeg and Chrome. In this folder:

    bun install
    bun run preview   # opens the HyperFrames player
    bun run render    # about 5 minutes; replaces stephen-day.mp4

`bun run build` writes the [HyperFrames](https://hyperframes.heygen.com) project to `build/`, which git ignores. The
libraries, fonts and sound effects come from npm packages rather than this repository, because each has its own license.

After a new render, `bash web.sh` makes the website's copy again; commit `web/` with it.

After the app's look changes, `bun run capture` saves its pages again. It needs Playwright (see `capture/capture.sh`), and
`SHOTS=folder` keeps a picture of each page. Buttons may have moved, so check that the cursor in `build.py` still lands on them.

Each render committed adds about 40 MB to the repository for good, so commit the ones worth keeping.
