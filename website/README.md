# Website

The public website at [stephen.cloud](https://stephen.cloud): home page, docs, agent skills, install guide, comparison, blog, release notes. Astro, static, no sign-in. The app ([web](../web)) links here and has no pages of its own about Stephen.

Content is written once, elsewhere in the repo:

- **Docs**: the Markdown in [docs](../docs), listed in [src/lib/docs.ts](src/lib/docs.ts). Links between the files become links between the pages. A section that moves to another page gets its old address in [src/lib/moved.ts](src/lib/moved.ts), so links to it keep working.
- **Drawings of the use cases** (`docs/images/case-*.svg`): drawn by [scripts/cases.ts](scripts/cases.ts) from a list of who does what. Five have a "Your tasks" column, drawn by [scripts/case-tasks.ts](scripts/case-tasks.ts) from what waits for what after a step, and a second version for phones with that column underneath (`case-*-phone.svg`). Change a list, run it, and change the numbered steps in `docs/github-cases.md` to match; a test compares them.
- **Blog**: the Markdown in [blog](../blog), listed with its date in [src/lib/blog.ts](src/lib/blog.ts). Its pictures are in `docs/images`, written as `../docs/images/NAME`; diagrams are SVG, `blog-*.svg`, about 480 wide so that their text can be read on a phone. When a post moves, add its old address to `redirects` in [astro.config.mjs](astro.config.mjs).
- **Release notes**: [CHANGELOG.md](../CHANGELOG.md), shown on `/releases/`. A release deploys the website, so its notes show soon after.
- **Comparison**: `/compare/` is the exception, written here. Its marks, prices, sources and the date they were read are in [src/lib/compare.ts](src/lib/compare.ts). When Stephen gains or loses something in the grid, change its column; read the other products' pages again before you move the date.
- **Skills**: every folder in [skills](../skills), listed on `/skills/` and served at `/.well-known/agent-skills/` for `npx skills add`.
- **Theme**: light only, on every device, so each screenshot and clip in `docs/images` exists once and is taken in the light theme. The app keeps its own theme setting.
- **Hero screenshot**: retaken from the offline demo with `doc-shots.mjs hero` in [web/scripts](../web/scripts), which also records where the callouts point. Their words are in `src/pages/index.astro`.
- **Speed**: the times under "Insanely fast" come from a live install, not the demo. [docs/speed.md](../docs/speed.md) has the numbers, the pictures and how to take them again; change both together.
- **Explainer video**: the home page shows a poster and loads the video only when someone presses play. Both files are in [video/web](../video/web), made from a full-size render by `video/web.sh render.mp4`. Run it after a new render and commit what it writes; no page changes. The file name gets a hash in the build, so browsers never keep an old one. At most 15 MB, checked by `bun run check`.
- **Clips**: `docs/images/clip-*.mp4`, recorded from the offline demo with `doc-clips.mjs`. In the Markdown each is a still that links to its video; the site plays it in place, muted, while it is on screen, and leaves the still for people who asked for less motion.
- **Address**: [site.ts](../site.ts), also read by the app's Docs links and the hosting stack.

```bash
bun install
bun run dev                                       # http://localhost:4321
bun run test && bun run build && bun run check    # check: types, every link and section, skill digests, sizes
bun scripts/cases.ts                              # redraw the use cases in the docs
bun scripts/og.ts                                 # redraw the picture shown when a link is shared
bun ../scripts/icons.ts                           # redraw the favicons and home-screen icons from logo.ts
```

Ship it from [infra](../infra) with `bun run deploy:website` (`diff:website` shows changes first). It is one stack, `PivotWebsite`, in us-east-1: S3, CloudFront, the certificate and the DNS records. It answers at the old address too, pivot.dinsor.org, and redirects from there. Both zones have to be on Route 53 in the same AWS account, and the first deploy to a new address needs that name free: delete any A or AAAA record it has. First time in an account: `bunx cdk bootstrap aws://<account>/us-east-1`.

## Deploy from GitHub

The [website workflow](../.github/workflows/website.yml) replaces the site's files after each release, or when you run it by hand. It stores no AWS keys ([how](../docs/design/releases.md#the-websites-workflow)). Set it up once, from `infra`, signed in to AWS and to `gh`:

```bash
bun run deploy:website   # adds the role that GitHub may use
bun run website:ci       # tells GitHub about it
gh workflow run website.yml
```

Changes to the hosting itself (`infra/lib/site-stack.ts`, `static-site.ts`) still need `bun run deploy:website`.
