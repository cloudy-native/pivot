/**
 * Site-wide constants. The product name is a placeholder: change PRODUCT here
 * and every page, title, meta tag, sitemap and OG card follows.
 */
export const PRODUCT = "LucidRelay";

/** Canonical origin of this marketing site. Used for canonical URLs, OG tags, sitemap. */
export const SITE_URL = process.env.SITE_URL ?? "https://lucidrelay.example";

/** One-line description: <meta name="description"> on Home, and OG fallback. */
export const TAGLINE = "A work tracker you drive from the keyboard, with an AI that does the busywork and shows its receipts.";

/** Primary nav, in order. Paths end in "/" (trailingSlash: "always"). */
export const NAV = [
  { href: "/docs/", label: "Docs" },
  { href: "/about/", label: "About" },
  { href: "/support/", label: "Support" },
] as const;

export const FOOTER_NAV = [
  { href: "/privacy/", label: "Privacy" },
  { href: "/support/", label: "Support" },
] as const;
