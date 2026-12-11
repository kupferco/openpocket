// OP #768: a tiny stale-while-revalidate store. A page request calls `peek` (never waits, never calls out); whoever may call out
// (the sweep, a webhook, or the background refresh a page starts) calls `refresh`.
export interface Swr<T> {
  /** The stored value (possibly old) or null. Starts a background refresh when it is missing or older than ttlMs; never waits. */
  peek(key: string, load: () => Promise<T>): { value: T | null; refreshing: boolean };
  refresh(key: string, load: () => Promise<T>): Promise<T | null>;
  clear(): void;
}
export function createSwr<T>(ttlMs: number, now: () => number = Date.now): Swr<T> {
  const store = new Map<string, { at: number; value: T }>();
  const inflight = new Map<string, Promise<T | null>>();
  const refresh = (key: string, load: () => Promise<T>): Promise<T | null> => {
    let p = inflight.get(key);
    if (!p) {
      p = load().then((value) => { store.set(key, { at: now(), value }); return value; }, (err) => { console.error(`swr ${key}: refresh failed`, err); return null; }).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    return p;
  };
  return {
    peek(key, load) {
      const hit = store.get(key);
      if (!hit || now() - hit.at >= ttlMs) void refresh(key, load);
      return { value: hit?.value ?? null, refreshing: inflight.has(key) };
    },
    refresh,
    clear: () => { store.clear(); inflight.clear(); },
  };
}
