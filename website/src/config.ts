/** Names and navigation for every page. The address is in ../../site.ts. */
export const PRODUCT = "Stephen";
export const TAGLINE = "Not your 1990s ticket tracker, and not an AI. Stephen keeps the list for one person and their AI agents. Free, with the source, and in your own AWS account.";

/** Paths end in "/" (trailingSlash: "always"). */
export const NAV = [
  { href: "/docs/", label: "Docs" },
  { href: "/skills/", label: "Skills" },
  { href: "/docs/install/", label: "Install" },
  { href: "/compare/", label: "Compare" },
  { href: "/blog/", label: "Blog" },
  { href: "/releases/", label: "Releases" },
  { href: "/about/", label: "About" },
  { href: "/support/", label: "Support" },
] as const;
