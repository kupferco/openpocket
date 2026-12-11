// OP #804: the page that is open asks the server to read its items from GitHub (tasks and features alike), once when it opens and
// every few seconds while it is visible. Only the items on the page, never the whole board; the server enforces a gap per item.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useVisiblePoll } from './live';

export const SYNC_EVERY_MS = 10_000;
export const SYNC_MAX_ITEMS = 25;

export interface SyncItems { taskIds?: number[]; featureIds?: number[] }

/** The items worth asking about: capped, no repeats. Pure. */
export function syncItems(i: SyncItems, cap = SYNC_MAX_ITEMS): SyncItems {
  const uniq = (a?: number[]) => [...new Set(a ?? [])].slice(0, cap);
  return { taskIds: uniq(i.taskIds), featureIds: uniq(i.featureIds).slice(0, 5) };
}

export function useGithubSync(items: () => SyncItems, after: () => void, every = SYNC_EVERY_MS): { syncing: boolean; syncNow: () => Promise<void> } {
  const [syncing, setSyncing] = useState(false);
  const busy = useRef(false);
  const itemsRef = useRef(items); itemsRef.current = items;
  const afterRef = useRef(after); afterRef.current = after;
  const syncNow = useCallback(async () => {
    const it = syncItems(itemsRef.current());
    if (busy.current || (!it.taskIds!.length && !it.featureIds!.length)) return;
    busy.current = true; setSyncing(true);
    try {
      const r = await api.reconcile(it);
      if (r.changed > 0) afterRef.current();
    } catch { /* GitHub or the network hiccuped: what is shown stays */ } finally { busy.current = false; setSyncing(false); }
  }, []);
  useEffect(() => { void syncNow(); }, [syncNow]);
  useVisiblePoll(() => void syncNow(), every);
  return { syncing, syncNow };
}
