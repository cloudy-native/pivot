# Website

> Superseded (Dec 2026): the docs, about, support and privacy pages now live in the app ([web/src/site](../web/src/site)), so the same nav shows signed in or out. This Astro site and its `PivotSite-<stage>` stack can be retired.

Marketing site: Astro, static, no client JavaScript. Pages: Home, Docs (placeholder), About, Support (placeholder), Privacy (placeholder, not legal text).

- Product name, site URL, nav: [src/config.ts](src/config.ts). After a rename, run `bun scripts/og.ts` to redraw `public/og.png`.
- Design: [dinsor-design](https://github.com/cloudy-native/dinsor-design), a git dependency pinned to a commit. Pages use its classes; [src/styles/site.css](src/styles/site.css) holds layout only, built from its tokens. Bump the commit in `package.json` to update.
- Speed: all CSS inlined per page, fonts preloaded and content-hashed, hover prerender via `<script type="speculationrules">` (a browser hint, not JS).

```bash
bun install
bun run dev                      # http://localhost:4321
bun run build && bun run check   # types, design lint (source + built pages), size budget
```

Hosting: `PivotSite-<stage>` stacks in [infra](../infra) (S3 + CloudFront), separate from the app. From `infra`: `bun run deploy:site:dev`. Set `SITE_URL` at build time once a domain exists.
