import { pool } from '../db.js';
import type { TaskEvent } from '../events.js';
import type { EventStore } from '../eventintake.js';

// Postgres store for recordEvent (table task_event_log in schema.sql).
export const pgEventStore: EventStore = {
  async insert(ev: TaskEvent, taskId: number | null) {
    const { type, source, at, repo, branch, sha, runId, key, ...rest } = ev as TaskEvent & Record<string, unknown>;
    void type;
    const payload = JSON.stringify(rest, (k, v) => (k === 'taskId' ? undefined : v));
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO task_event_log (type, source, task_id, repo, branch, sha, run_id, payload, dedupe_key, occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id`,
      [ev.type, source, taskId, `${repo.owner}/${repo.name}`, branch ?? null, sha ?? null, runId ?? null, payload, key ?? null, new Date(at) > new Date(0) ? at : new Date().toISOString()],
    );
    if (ins.rows[0]) return { id: Number(ins.rows[0].id), dup: false };
    // Same delivery seen before: handled -> duplicate; stored but never handled (a crash or error) -> run it again.
    const { rows } = await pool.query<{ id: string; handled_at: Date | null }>('SELECT id, handled_at FROM task_event_log WHERE dedupe_key = $1', [key]);
    return { id: Number(rows[0]!.id), dup: !!rows[0]!.handled_at };
  },
  async markHandled(id, result, ok = true) {
    await pool.query(`UPDATE task_event_log SET handled_at = ${ok ? 'now()' : 'NULL'}, result = $2 WHERE id = $1`, [id, result]);
  },
};

export async function purgeTaskEvents(days = 30): Promise<number> {
  const r = await pool.query('DELETE FROM task_event_log WHERE received_at < now() - make_interval(days => $1)', [days]);
  return r.rowCount ?? 0;
}
