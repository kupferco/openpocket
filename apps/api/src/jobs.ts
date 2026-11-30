// Durable jobs: a table, a lease-locking runner, backoff, idempotent enqueue.
// The runner is called by the cron-style endpoint (POST /hooks/jobs), by pokes
// after webhooks and by the Node server's local interval. Handlers must be
// idempotent: a job whose runner crashed is run again once its lease expires.

export interface Job {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  dedupeKey: string | null;
  runAt: number;
  lockedUntil: number | null;
  attempts: number;
  lastError: string | null;
  status: 'pending' | 'failed';
}

export interface JobStore {
  // With a dedupeKey, a still-pending job with that key is rescheduled instead of duplicated.
  enqueue(j: { kind: string; payload?: Record<string, unknown>; runAt: number; dedupeKey?: string | null }): Promise<void>;
  // Atomically leases up to `limit` due jobs; two callers never get the same job.
  claim(now: number, leaseMs: number, limit: number): Promise<Job[]>;
  done(id: number): Promise<void>;
  // countAttempt false: the run does not count towards MAX_ATTEMPTS (RetryLater).
  retry(id: number, runAt: number, error: string, countAttempt?: boolean): Promise<void>;
  fail(id: number, error: string): Promise<void>;
  cancel(dedupeKey: string): Promise<void>;
}

export type Handler = (payload: Record<string, unknown>, job: Job) => Promise<void>;

// A handler that cannot act yet (the state it needs lives on another instance, say) throws this
// instead of returning: returning means done and deletes the job. The job runs again at runAt
// and the run does not count as an attempt.
export class RetryLater extends Error {
  constructor(public runAt: number, reason = 'retry later') { super(reason); this.name = 'RetryLater'; }
}

export const LEASE_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 8;
// 5 s, 10 s, 20 s ... capped at 15 minutes.
export const backoffMs = (attempts: number): number => Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 15 * 60_000);

export interface RunOpts {
  now?: () => number;
  leaseMs?: number;
  batch?: number;
  maxAttempts?: number;
  onError?: (job: Job, err: unknown) => void;
}

// Runs every due job once. Returns how many succeeded.
export async function runJobs(store: JobStore, handlers: Record<string, Handler>, opts: RunOpts = {}): Promise<number> {
  const now = opts.now ?? Date.now;
  const max = opts.maxAttempts ?? MAX_ATTEMPTS;
  const jobs = await store.claim(now(), opts.leaseMs ?? LEASE_MS, opts.batch ?? 20);
  let ok = 0;
  for (const job of jobs) {
    const handler = handlers[job.kind];
    try {
      if (!handler) throw new Error(`No handler for job kind ${job.kind}`);
      await handler(job.payload, job);
      await store.done(job.id);
      ok++;
    } catch (err) {
      if (err instanceof RetryLater) {
        await store.retry(job.id, err.runAt, err.message.slice(0, 2000), false);
        continue;
      }
      opts.onError?.(job, err);
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 2000);
      if (job.attempts >= max) await store.fail(job.id, msg);
      else await store.retry(job.id, now() + backoffMs(job.attempts), msg);
    }
  }
  return ok;
}

// In-memory store with the same semantics, for tests.
export function memoryJobStore(): JobStore & { all: Job[] } {
  const all: Job[] = [];
  let id = 0;
  return {
    all,
    async enqueue(j) {
      const existing = j.dedupeKey ? all.find((x) => x.dedupeKey === j.dedupeKey && x.status === 'pending') : undefined;
      if (existing) {
        existing.runAt = j.runAt;
        existing.payload = j.payload ?? {};
        return;
      }
      all.push({ id: ++id, kind: j.kind, payload: j.payload ?? {}, dedupeKey: j.dedupeKey ?? null, runAt: j.runAt, lockedUntil: null, attempts: 0, lastError: null, status: 'pending' });
    },
    async claim(now, leaseMs, limit) {
      const due = all.filter((x) => x.status === 'pending' && x.runAt <= now && (x.lockedUntil === null || x.lockedUntil < now)).sort((a, b) => a.runAt - b.runAt).slice(0, limit);
      for (const j of due) { j.lockedUntil = now + leaseMs; j.attempts++; }
      return due.map((j) => ({ ...j }));
    },
    async done(jid) { all.splice(all.findIndex((x) => x.id === jid), 1); },
    async retry(jid, runAt, error, countAttempt = true) { const j = all.find((x) => x.id === jid)!; if (!countAttempt) j.attempts--; j.runAt = runAt; j.lockedUntil = null; j.lastError = error; },
    async fail(jid, error) { const j = all.find((x) => x.id === jid)!; j.status = 'failed'; j.lockedUntil = null; j.lastError = error; },
    async cancel(key) { const i = all.findIndex((x) => x.dedupeKey === key && x.status === 'pending'); if (i >= 0) all.splice(i, 1); },
  };
}
