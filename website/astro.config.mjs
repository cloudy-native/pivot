// @ts-check
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "astro/config";
import { SITE_URL } from "./src/site.ts";

// Static pages with their CSS inlined. The only scripts are small enhancements
// (copy buttons, the docs section marker, the home page's speed grid); every
// page reads fine without them.
export default defineConfig({
  site: SITE_URL,
  output: "static",
  trailingSlash: "always",
  build: { format: "directory", inlineStylesheets: "always", assets: "_astro" },
  prefetch: false,
  devToolbar: { enabled: false },
  compressHTML: true,
  // assetsInlineLimit 0: the content security policy allows script files, not inline scripts.
  vite: { plugins: [solid()], build: { assetsInlineLimit: 0 } },
});
