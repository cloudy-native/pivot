import { SITE_URL } from "../../website/src/site";

/** Docs and help are on the public website (website/), written once. The app only links there. */
export const DOCS_URL = `${SITE_URL}/docs/`;
export const HELP_LINKS = [
  { icon: "book", label: "Docs", href: DOCS_URL },
  { icon: "lifebuoy", label: "Support", href: `${SITE_URL}/support/` },
] as const;
