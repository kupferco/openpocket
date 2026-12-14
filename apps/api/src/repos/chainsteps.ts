import { pool } from '../db.js';
import type { ChainStore, StepRow } from '../chains.js';

const map = (r: Record<string, unknown>): StepRow => ({
  id: Number(r.id), chainId: String(r.chain_id), eventKind: r.event_kind as StepRow['eventKind'], dedupeKey: String(r.dedupe_key),
  subjectType: r.subject_type as StepRow['subjectType'], subjectId: r.subject_id == null ? null : Number(r.subject_id),
  projectId: r.project_id == null ? null : Number(r.project_id), step: r.step as StepRow['step'], position: Number(r.position),
  state: r.state as StepRow['state'], attempts: Number(r.attempts), result: (r.result as string | null) ?? null, reason: (r.reason as string | null) ?? null,
  causedBy: r.caused_by == null ? null : Number(r.caused_by), startedAt: r.started_at ? new Date(r.started_at as string).toISOString() : null,
});

export const pgChainStore: ChainStore = {
  async add(rows) {
    const out: StepRow[] = [];
    for (const r of rows) {
      const { rows: got } = await pool.query(
        `INSERT INTO chain_steps (chain_id, event_kind, dedupe_key, subject_type, subject_id, project_id, step, position, caused_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (dedupe_key, step) DO NOTHING RETURNING *`,
        [r.chainId, r.eventKind, r.dedupeKey, r.subjectType, r.subjectId, r.projectId, r.step, r.position, r.causedBy],
      );
      if (got[0]) out.push(map(got[0]));
    }
    return out;
  },
  async claim(id) {
    const r = await pool.query(`UPDATE chain_steps SET state = 'running', started_at = now() WHERE id = $1 AND state = 'waiting'`, [id]);
    return (r.rowCount ?? 0) === 1;
  },
  async finish(id, state, patch = {}) {
    await pool.query(
      `UPDATE chain_steps SET state = $2, result = COALESCE($3, result), reason = COALESCE($4, reason), attempts = COALESCE($5, attempts),
         finished_at = CASE WHEN $2 IN ('done','stopped') THEN now() ELSE NULL END WHERE id = $1`,
      [id, state, patch.result ?? null, patch.reason ?? null, patch.attempts ?? null],
    );
  },
  async waiting() {
    const { rows } = await pool.query(`SELECT * FROM chain_steps WHERE state = 'waiting' ORDER BY id`);
    return rows.map(map);
  },
  async older(state, before) {
    const { rows } = await pool.query(
      `SELECT * FROM chain_steps WHERE state = $1 AND ${state === 'running' ? 'started_at' : 'created_at'} < $2 ORDER BY id`, [state, before]);
    return rows.map(map);
  },
};

/** Finished rows are kept 30 days. */
export async function purgeChainSteps(days = 30): Promise<number> {
  const r = await pool.query(`DELETE FROM chain_steps WHERE state IN ('done','stopped') AND finished_at < now() - make_interval(days => $1)`, [days]);
  return r.rowCount ?? 0;
}
