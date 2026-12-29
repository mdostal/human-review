import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const WEEK = 7 * 24 * 60 * 60 * 1000;

/**
 * Calls `found` once for each request that `list` gives, so that the person gets a push. The file remembers them across restarts.
 * Each one is written down first: after a crash a push may be missing, but never comes twice. Returns a function that ends it.
 */
export function watchList<T extends { requestHash: string }>(name: string, list: () => Promise<T[]>, file: string, found: (request: T) => void, seconds = 15): () => void {
  let known: Record<string, number> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const look = async () => {
    const requests = await list().catch(() => null);
    const fresh = requests?.filter(({ requestHash }) => !Object.hasOwn(known, requestHash));
    if (!requests || !fresh!.length) return;
    const now = Date.now();
    const listed = new Set(requests.map(({ requestHash }) => requestHash));
    const kept = Object.entries(known).filter(([hash, at]) => listed.has(hash) || at > now - WEEK);
    const next = Object.fromEntries([...kept, ...fresh!.map(({ requestHash }) => [requestHash, now])]);
    writeFileSync(`${file}.new`, JSON.stringify(next), { mode: 0o600 });
    renameSync(`${file}.new`, file);
    known = next;
    fresh!.forEach(found);
  };
  const safely = () => void look().catch((error) => console.error(`${name}: ${error.message}`));
  safely();
  const timer = setInterval(safely, seconds * 1000).unref();
  return () => clearInterval(timer);
}
