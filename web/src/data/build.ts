/**
 * Is a newer build of the app out? A tab keeps running the one it opened with.
 * Every build names its files after their content, so a page that asks for a
 * file this tab doesn't have is a newer one. Reads one static file, never the
 * API or the database.
 */

/** The built files a page asks for. None in local development. */
export const assetsIn = (html: string): string[] => [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]).sort();

/** What names the newer build, or null if this tab has the latest, or it can't be told. */
export function newerBuild(html: string, mine: ReadonlySet<string>): string | null {
  const theirs = assetsIn(html);
  return theirs.some((a) => !mine.has(a)) ? theirs.join() : null;
}

/** What this tab was built from: the files it opened with. */
let mine: ReadonlySet<string> | undefined;
const ours = () => (mine ??= new Set(assetsIn(document.documentElement.outerHTML)));

/** Ask now. Names the newer build, or null if there is none or it can't be told (offline, say). */
export async function lookForBuild(): Promise<string | null> {
  try {
    const res = await fetch("/index.html", { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    return res.ok ? newerBuild(await res.text(), ours()) : null;
  } catch {
    return null;
  }
}

const EVERY_MS = 10 * 60_000;
/** Going back and forth between tabs doesn't need a look each time. */
const LEAST_MS = 60_000;

/** Look now and then, and when you come back to the tab. Returns a function that stops. */
export function watchBuild(onNewer: (build: string) => void): () => void {
  ours();
  let lookedAt = Date.now();
  const look = async () => {
    if (document.visibilityState === "hidden" || Date.now() - lookedAt < LEAST_MS) return;
    lookedAt = Date.now();
    const newer = await lookForBuild();
    if (newer) onNewer(newer);
  };
  const timer = setInterval(look, EVERY_MS);
  document.addEventListener("visibilitychange", look);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", look);
  };
}
