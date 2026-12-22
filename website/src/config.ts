/** Names and navigation for every page. The address is in ../../site.ts. */
export const PRODUCT = "Pivot";
export const TAGLINE = "A tracker for one person's AI-agent projects. Free, with the source, and in your own AWS account.";

/** Paths end in "/" (trailingSlash: "always"). */
export const NAV = [
  { href: "/docs/", label: "Docs" },
  { href: "/skills/", label: "Skills" },
  { href: "/docs/install/", label: "Install" },
  { href: "/blog/", label: "Blog" },
  { href: "/about/", label: "About" },
  { href: "/support/", label: "Support" },
] as const;
