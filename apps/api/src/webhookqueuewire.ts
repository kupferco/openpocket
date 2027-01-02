import { pool } from './db.js';
import { config } from './config.js';
import { handleGithubDelivery } from './githubwebhook.js';
import { hookActions, pgHookStore } from './githubwebhookwire.js';
import { recordRunDuration } from './contractwire.js';
import { deliveryFacts } from './webhooklog.js';
import { drain, serialDrainer, type QueueStore, type QueuedDelivery, type Handler } from './webhookqueue.js';

// Postgres store of the webhook queue: the `webhook_log` table (OP #612) with status columns (OP #642).

const ms = (col: string) => `(extract(epoch from ${col}) * 1000)::bigint`;

export const pgQueueStore: QueueStore = {
  async save(d) {
    const f = deliveryFacts(d.event, d.payload);
    const r = await pool.query<{ id: string }>(
      `INSERT INTO webhook_log (event, action, repo, sha, run_id, delivery, result, status, payload, via_repo_hook)
       VALUES ($1,$2,$3,$4,$5,$6,'queued','queued',$7,$8)
       ON CONFLICT (delivery) WHERE delivery IS NOT NULL AND status IS NOT NULL
       DO UPDATE SET status = 'queued', attempts = 0, next_attempt_at = NULL, claimed_at = NULL, payload = EXCLUDED.payload, result = 'queued again (redelivered)'
         WHERE webhook_log.status = 'failed'
       RETURNING id`,
      [f.event, f.action, f.repo ?? d.repo, f.sha, f.runId, d.delivery, JSON.stringify(d.payload), d.viaRepoHook === true]);
    return r.rows[0] ? { id: Number(r.rows[0].id), duplicate: false } : { id: 0, duplicate: true };
  },
  async open() {
    const r = await pool.query(
      `SELECT id, event, delivery, repo, payload, via_repo_hook, status, attempts, ${ms('next_attempt_at')} AS next_at, ${ms('claimed_at')} AS claimed_at
         FROM webhook_log WHERE status IN ('queued','processing','retry') ORDER BY id LIMIT 500`);
    return r.rows.map((x): QueuedDelivery => ({
      id: Number(x.id), event: x.event, delivery: x.delivery, repo: x.repo, payload: x.payload ?? {}, viaRepoHook: x.via_repo_hook === true, status: x.status, attempts: x.attempts,
      nextAt: x.next_at === null ? null : Number(x.next_at), claimedAt: x.claimed_at === null ? null : Number(x.claimed_at),
    }));
  },
  async claim(id, now, staleBefore) {
    const r = await pool.query(
      `UPDATE webhook_log SET status = 'processing', claimed_at = to_timestamp($2 / 1000.0)
        WHERE id = $1 AND (status IN ('queued','retry') OR (status = 'processing' AND claimed_at <= to_timestamp($3 / 1000.0)))`, [id, now, staleBefore]);
    return (r.rowCount ?? 0) > 0;
  },
  async done(id, result) {
    await pool.query(`UPDATE webhook_log SET status = 'done', result = $2, payload = NULL, claimed_at = NULL, processed_at = now() WHERE id = $1`, [id, result.slice(0, 300)]);
  },
  async retry(id, attempts, error, nextAt) {
    await pool.query(`UPDATE webhook_log SET status = 'retry', attempts = $2, result = $3, claimed_at = NULL, next_attempt_at = to_timestamp($4 / 1000.0) WHERE id = $1`,
      [id, attempts, `error (attempt ${attempts}): ${error}`.slice(0, 300), nextAt]);
  },
  async fail(id, attempts, error) {
    await pool.query(`UPDATE webhook_log SET status = 'failed', attempts = $2, result = $3, claimed_at = NULL, processed_at = now() WHERE id = $1`,
      [id, attempts, `error: ${error}`.slice(0, 300)]);
  },
};

const handle: Handler = async (d) => {
  const out = await handleGithubDelivery(d.event, d.delivery, d.payload, { store: pgHookStore, actions: hookActions, multi: config.mode === 'multi', viaRepoHook: d.viaRepoHook === true });
  if (d.event === 'workflow_run') await recordRunDuration(d.payload);
  return out.result;
};

/** Processes the saved deliveries, one at a time per repo and in order. Safe to call often. */
export const processWebhookQueue = serialDrainer(() => drain(pgQueueStore, handle));

/** On startup and every minute: deliveries saved but never processed (the instance stopped mid-way, or a retry is due). */
export function startWebhookQueue(everyMs = 60_000): void {
  const run = () => void processWebhookQueue().catch((err) => console.error('webhook queue failed', err));
  run();
  setInterval(run, everyMs).unref();
}
