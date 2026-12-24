const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read again after a change, and try a few more times if that fails: nothing
 * else would, until the next change. Gives up, so a tab never keeps the
 * database awake. `wanted` turns false when a newer read has taken over.
 */
export async function retrying<T>(read: () => Promise<T>, wanted: () => boolean = () => true, waits = [2_000, 10_000, 30_000]): Promise<T> {
  for (const ms of waits) {
    try {
      return await read();
    } catch (e) {
      await sleep(ms);
      if (!wanted()) throw e;
    }
  }
  return read();
}
