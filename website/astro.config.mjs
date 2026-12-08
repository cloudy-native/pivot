// @ts-check
import { defineConfig } from "astro/config";
import { SITE_URL } from "./src/config.ts";

// Static, zero client JS. Every stylesheet is inlined into its page (one request
// per navigation). Hover prefetch comes from <script type="speculationrules">,
// a browser hint, not JavaScript.
export default defineConfig({
  site: SITE_URL,
  output: "static",
  trailingSlash: "always",
  build: { format: "directory", inlineStylesheets: "always", assets: "_astro" },
  prefetch: false,
  devToolbar: { enabled: false },
  compressHTML: true,
  // Unminified CSS keeps token values verbatim so the dinsor lint can check the built pages. Cost: ~0.8 KB gzipped a page.
  vite: { build: { cssMinify: false } },
});
