/** Where the last open view is remembered. On its own so the signed-out page needn't load the app's store. */
export const ROUTE_KEY = "pivot.route";

/** GitHub sends people back here after making or installing the app. */
export const isGitHubPage = () => location.pathname.startsWith("/github/");
