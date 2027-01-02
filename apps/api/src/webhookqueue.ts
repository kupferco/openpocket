// Webhook deliveries are saved first and processed afterwards (OP #642). Pure rules plus a store interface; the Postgres store
// is in webhookqueuewire.ts and uses the existing `webhook_log` table (OP #612) with a few more columns, not a second log.
//
// Order: deliveries of one repo run strictly one at a time in the order they arrived (a delivery that is waiting for a retry holds back
// the later ones of its repo, so a board change never lands before the checks event that came first). Other repos go on meanwhile.
// A delivery is done, retried a few times with a pause, then failed for good (the sweep stays the safety net).

export const MAX_ATTEMPTS = 4;
/** Pause before attempt n+1 after attempt n failed, in ms. */
export const RETRY_PAUSE_MS = [10_000, 30_000, 120_000];
/** A delivery claimed this long ago by an instance that never finished it counts as abandoned (stopped mid-way). */
export const CLAIM_TIMEOUT_MS = 5 * 60_000;

export type DeliveryStatus = 'queued' | 'processing' | 'retry' | 'done' | 'failed';

export interface QueuedDelivery {
  id: number;
  event: string;
  delivery: string | null;
  repo: string | null;
  payload: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Signed with the repo webhook's own per-project secret (no installation in the payload). */
  viaRepoHook?: boolean;
  status: DeliveryStatus;
  attempts: number;
  /** Not before this time (ms since epoch); null = now. */
  nextAt: number | null;
  /** When an instance claimed it (ms since epoch); null = not claimed. */
  claimedAt: number | null;
}

export interface QueueStore {
  /** Saves a new delivery. A delivery id already saved is a duplicate (a failed one is queued again: someone redelivered it by hand). */
  save(d: { event: string; delivery: string | null; repo: string | null; payload: Record<string, any>; viaRepoHook?: boolean }): Promise<{ id: number; duplicate: boolean }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Everything not done or failed, oldest first. */
  open(): Promise<QueuedDelivery[]>;
  /** Takes it for processing; false when another instance (or an earlier call) already did. `staleBefore`: an older claim may be taken over. */
  claim(id: number, now: number, staleBefore: number): Promise<boolean>;
  done(id: number, result: string): Promise<void>;
  retry(id: number, attempts: number, error: string, nextAt: number): Promise<void>;
  fail(id: number, attempts: number, error: string): Promise<void>;
}

export interface Handler { (d: QueuedDelivery): Promise<string> }

/** The deliveries that may run now: for each repo, only its oldest open delivery, and only when it is not waiting for a pause or another instance. */
export function runnable(open: QueuedDelivery[], now: number): QueuedDelivery[] {
  const heads = new Map<string, QueuedDelivery>();
  for (const d of [...open].sort((a, b) => a.id - b.id)) {
    const key = (d.repo ?? '').toLowerCase();
    if (!heads.has(key)) heads.set(key, d);
  }
  return [...heads.values()].filter((d) => {
    if (d.status === 'processing') return d.claimedAt !== null && d.claimedAt <= now - CLAIM_TIMEOUT_MS; // abandoned: pick it up again
    return d.nextAt === null || d.nextAt <= now;
  });
}

/**
 * Processes what can run now, each repo's queue one delivery at a time, in order. Returns how many were handled (done, retried or failed).
 * Repos are walked one after another too, so one process never has two handlers running at once.
 */
export async function drain(store: QueueStore, handle: Handler, now: () => number = Date.now, log: (m: string, e?: unknown) => void = console.error): Promise<number> {
  let handled = 0;
  for (let guard = 0; guard < 1000; guard++) {
    const t = now();
    const next = runnable(await store.open(), t);
    let progressed = false;
    for (const d of next) {
      if (!(await store.claim(d.id, t, t - CLAIM_TIMEOUT_MS))) continue;
      progressed = true;
      handled++;
      const attempts = d.attempts + 1;
      try {
        await store.done(d.id, await handle(d));
      } catch (err) {
        const msg = (err as Error)?.message ?? String(err);
        log(`webhook delivery ${d.id} (${d.event}) failed, attempt ${attempts}`, err);
        if (attempts >= MAX_ATTEMPTS) await store.fail(d.id, attempts, msg);
        else await store.retry(d.id, attempts, msg, now() + (RETRY_PAUSE_MS[attempts - 1] ?? RETRY_PAUSE_MS[RETRY_PAUSE_MS.length - 1]!));
      }
    }
    if (!progressed) break;
  }
  return handled;
}

/** One drain at a time per process; a call while one runs just asks it to look again before it stops. */
export function serialDrainer(run: () => Promise<number>): () => Promise<void> {
  let running = false;
  let again = false;
  return async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      do { again = false; await run(); } while (again);
    } finally { running = false; }
  };
}
