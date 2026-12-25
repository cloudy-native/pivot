// @ts-check
import { defineConfig } from "astro/config";
import { SITE_URL } from "../site.ts";

// Static pages with their CSS inlined. The only scripts are small enhancements
// (copy buttons, the docs section marker, clips); every
// page reads fine without them.
export default defineConfig({
  site: SITE_URL,
  output: "static",
  trailingSlash: "always",
  build: { format: "directory", inlineStylesheets: "always", assets: "_astro" },
  // Posts that moved. Each old address becomes a page that sends the reader on.
  redirects: { "/blog/how-pivot-is-built/": "/blog/how-stephen-is-built/" },
  prefetch: false,
  devToolbar: { enabled: false },
  compressHTML: true,
  // assetsInlineLimit 0: the content security policy allows script files, not inline scripts.
  vite: { build: { assetsInlineLimit: 0 } },
});
