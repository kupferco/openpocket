import { pool } from './db.js';
import { runJobs, type Handler, type Job, type JobStore } from './jobs.js';

const toJob = (r: Record<string, unknown>): Job => ({
  id: Number(r.id), kind: r.kind as string, payload: (r.payload ?? {}) as Record<string, unknown>, dedupeKey: (r.dedupe_key as string | null) ?? null,
  runAt: new Date(r.run_at as string).getTime(), lockedUntil: r.locked_until ? new Date(r.locked_until as string).getTime() : null,
  attempts: Number(r.attempts), lastError: (r.last_error as string | null) ?? null, status: r.status as Job['status'],
});

export const pgJobStore: JobStore = {
  async enqueue(j) {
    const at = new Date(j.runAt);
    const payload = JSON.stringify(j.payload ?? {});
    if (!j.dedupeKey) {
      await pool.query('INSERT INTO jobs (kind, payload, run_at) VALUES ($1, $2, $3)', [j.kind, payload, at]);
      return;
    }
    await pool.query(
      `INSERT INTO jobs (kind, payload, run_at, dedupe_key) VALUES ($1, $2, $3, $4)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'pending'
       DO UPDATE SET run_at = EXCLUDED.run_at, payload = EXCLUDED.payload`,
      [j.kind, payload, at, j.dedupeKey],
    );
  },
  async claim(now, leaseMs, limit) {
    const { rows } = await pool.query(
      `UPDATE jobs SET locked_until = $2, attempts = attempts + 1
       WHERE id IN (
         SELECT id FROM jobs WHERE status = 'pending' AND run_at <= $1 AND (locked_until IS NULL OR locked_until < $1)
         ORDER BY run_at LIMIT $3 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [new Date(now), new Date(now + leaseMs), limit],
    );
    return rows.map(toJob);
  },
  async done(id) { await pool.query('DELETE FROM jobs WHERE id = $1', [id]); },
  async retry(id, runAt, error, countAttempt = true) { await pool.query(`UPDATE jobs SET run_at = $2, locked_until = NULL, last_error = $3${countAttempt ? '' : ', attempts = GREATEST(attempts - 1, 0)'} WHERE id = $1`, [id, new Date(runAt), error]); },
  async fail(id, error) { await pool.query("UPDATE jobs SET status = 'failed', locked_until = NULL, last_error = $2 WHERE id = $1", [id, error]); },
  async cancel(key) { await pool.query("DELETE FROM jobs WHERE dedupe_key = $1 AND status = 'pending'", [key]); },
};

// The dedupe keys of the pending jobs of one kind.
export async function pendingJobKeys(kind: string): Promise<Set<string>> {
  const { rows } = await pool.query("SELECT dedupe_key FROM jobs WHERE kind = $1 AND status = 'pending' AND dedupe_key IS NOT NULL", [kind]);
  return new Set(rows.map((r) => r.dedupe_key as string));
}

export const handlers: Record<string, Handler> = {};
export const registerHandler = (kind: string, h: Handler): void => { handlers[kind] = h; };

let running: Promise<number> | null = null;
// Runs due jobs; calls while a run is in progress share it. Used by the
// endpoint, the local interval and pokes after webhooks.
export function runDueJobs(): Promise<number> {
  running ??= runJobs(pgJobStore, handlers, { onError: (j, err) => console.error(`job ${j.id} (${j.kind}) failed`, err) }).finally(() => { running = null; });
  return running;
}
// Resolves when the due jobs have run: callers in request handlers await it, because Cloud Run throttles the CPU once the response is sent.
export const pokeJobs = (): Promise<void> => runDueJobs().then(() => undefined, (err) => console.error('job poke failed', err));
