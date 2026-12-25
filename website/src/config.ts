/** Names and navigation for every page. The address is in ../../site.ts. */
import { REPO_URL } from "../../site";

export const PRODUCT = "Stephen";
export const TAGLINE = "Work with your agents, not around them. Stephen lets you and your AI agents manage projects together. Free, with the source, and in your own AWS account.";

/** The license, with the additional term about hosting for others. */
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

/** What the site asks visitors to do. Hosted sign-ups aren't open yet, so the second line isn't a link. */
export const CTA = { href: "/docs/install/", label: "Run your private instance today", hosted: "Hosted sign-ups coming soon" };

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
