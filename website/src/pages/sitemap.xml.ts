import type { APIRoute } from "astro";
import { POSTS } from "../lib/blog";
import { DOCS } from "../lib/docs";

// Every page except 404. Add new pages here.
const PAGES = ["/", ...DOCS.map((d) => d.href), "/skills/", "/compare/", "/blog/", ...POSTS.map((p) => p.href), "/releases/", "/about/", "/support/", "/privacy/"];

export const GET: APIRoute = ({ site }) => {
  const urls = PAGES.map((p) => `<url><loc>${new URL(p, site).href}</loc></url>`).join("");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`,
    { headers: { "Content-Type": "application/xml" } },
  );
};
