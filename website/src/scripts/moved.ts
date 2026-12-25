/** Sends an old link into the docs, such as /docs/#connect-github, to the page its section moved to. */
import { MOVED } from "../lib/moved";

function follow() {
  const to = MOVED[location.pathname]?.[location.hash.slice(1)];
  if (to) location.replace(to);
}
addEventListener("hashchange", follow);
follow();
