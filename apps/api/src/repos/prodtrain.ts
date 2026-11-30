import { pool } from '../db.js';
import { FINAL, IN_FLIGHT, LIVE_MEMBER, checkBatchMoves, type Batch, type BatchPatch, type Member, type MemberPatch, type TrainRepo } from '../prodtrain.js';

// The prod train tables (prod_batches, prod_batch_members). The unique indexes in schema.sql are the rules:
// one open batch and one batch in flight per project, one live membership per task. Takes the pool as an argument
// so tests can use their own connection.

export interface Queryable { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> }

const ms = (d: Date | string | null): number | null => (d ? new Date(d).getTime() : null);
const at = (n: number | null | undefined): Date | null => (n === null || n === undefined ? null : new Date(n));

const batch = (r: any): Batch => ({
  id: Number(r.id), projectId: Number(r.project_id), status: r.status, openedAt: ms(r.opened_at)!, windowClosesAt: ms(r.window_closes_at)!,
  hardDeadlineAt: ms(r.hard_deadline_at)!, lockedBy: r.locked_by, lockedUntil: ms(r.locked_until), attempts: r.attempts,
  deploySha: r.deploy_sha, deployRunId: r.deploy_run_id === null ? null : Number(r.deploy_run_id), mergedAt: ms(r.merged_at),
  finishedAt: ms(r.finished_at), result: r.result, note: r.note,
});
const member = (r: any): Member => ({
  batchId: Number(r.batch_id), taskId: Number(r.task_id), prNumber: r.pr_number, force: r.force, approvedSha: r.approved_sha, state: r.state,
  waitingSince: ms(r.waiting_since), skipReason: r.skip_reason, mergeSha: r.merge_sha, requestedAt: ms(r.requested_at)!,
});

const BATCH_COLS: Record<keyof BatchPatch, string> = {
  windowClosesAt: 'window_closes_at', deploySha: 'deploy_sha', deployRunId: 'deploy_run_id', mergedAt: 'merged_at',
  finishedAt: 'finished_at', result: 'result', note: 'note',
};
const DATE_FIELDS = new Set(['windowClosesAt', 'mergedAt', 'finishedAt']);

function setClause(patch: BatchPatch, first: number): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    params.push(DATE_FIELDS.has(k) ? at(v as number | null) : v);
    parts.push(`${BATCH_COLS[k as keyof BatchPatch]} = $${first + params.length - 1}`);
  }
  return { sql: parts.length ? ', ' + parts.join(', ') : '', params };
}

export function pgTrainRepo(db: Queryable = pool): TrainRepo {
  return {
    async getBatch(id) { const { rows } = await db.query('SELECT * FROM prod_batches WHERE id = $1', [id]); return rows[0] ? batch(rows[0]) : null; },
    async members(batchId) { const { rows } = await db.query('SELECT * FROM prod_batch_members WHERE batch_id = $1 ORDER BY requested_at, task_id', [batchId]); return rows.map(member); },
    async openBatch(projectId, o) {
      await db.query(
        `INSERT INTO prod_batches (project_id, status, opened_at, window_closes_at, hard_deadline_at) VALUES ($1, 'open', $2, $3, $4)
         ON CONFLICT (project_id) WHERE status = 'open' DO NOTHING`,
        [projectId, at(o.now), at(o.windowClosesAt), at(o.hardDeadlineAt)]);
      const { rows } = await db.query("SELECT * FROM prod_batches WHERE project_id = $1 AND status = 'open'", [projectId]);
      return batch(rows[0]);
    },
    async addMember(m) {
      const { rowCount } = await db.query(
        `INSERT INTO prod_batch_members (batch_id, task_id, pr_number, force, approved_sha, state, waiting_since, requested_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [m.batchId, m.taskId, m.prNumber, m.force, m.approvedSha, m.state, at(m.waitingSince), at(m.requestedAt)]);
      return (rowCount ?? 0) > 0;
    },
    async removeMember(taskId) {
      const { rows } = await db.query(
        `DELETE FROM prod_batch_members m USING prod_batches b
          WHERE m.batch_id = b.id AND b.status = 'open' AND m.task_id = $1 AND m.state = ANY($2) RETURNING m.batch_id`,
        [taskId, LIVE_MEMBER]);
      return rows[0] ? { removed: true, batchId: Number(rows[0].batch_id) } : { removed: false, batchId: null };
    },
    async updateBatch(id, patch) { const s = setClause(patch, 2); if (s.sql) await db.query(`UPDATE prod_batches SET id = id${s.sql} WHERE id = $1`, [id, ...s.params]); },
    async setMember(batchId, taskId, patch: MemberPatch) {
      await db.query(
        `UPDATE prod_batch_members SET state = COALESCE($3, state), skip_reason = COALESCE($4, skip_reason),
                merge_sha = COALESCE($5, merge_sha), waiting_since = COALESCE($6, waiting_since),
                approved_sha = COALESCE($7, approved_sha)
          WHERE batch_id = $1 AND task_id = $2`,
        [batchId, taskId, patch.state ?? null, patch.skipReason ?? null, patch.mergeSha ?? null, at(patch.waitingSince), patch.approvedSha ?? null]);
    },
    async moveMembers(from, taskIds, to) {
      await db.query('UPDATE prod_batch_members SET batch_id = $3 WHERE batch_id = $1 AND task_id = ANY($2)', [from, taskIds, to]);
    },
    async claim(id, me, now, leaseMs) {
      const { rows } = await db.query(
        `UPDATE prod_batches SET locked_by = $2, locked_until = $4, attempts = attempts + 1
          WHERE id = $1 AND (locked_until IS NULL OR locked_until < $3) RETURNING *`,
        [id, me, at(now), at(now + leaseMs)]);
      return rows[0] ? batch(rows[0]) : null;
    },
    async extendLease(id, me, now, leaseMs) {
      const { rowCount } = await db.query('UPDATE prod_batches SET locked_until = $3 WHERE id = $1 AND locked_by = $2', [id, me, at(now + leaseMs)]);
      return (rowCount ?? 0) > 0;
    },
    async release(id, me) { await db.query('UPDATE prod_batches SET locked_by = NULL, locked_until = NULL WHERE id = $1 AND locked_by = $2', [id, me]); },
    async transition(id, from, to, patch = {}) {
      checkBatchMoves(id, from, to);
      const s = setClause(patch, 4);
      try {
        const { rowCount } = await db.query(`UPDATE prod_batches SET status = $3${s.sql} WHERE id = $1 AND status = ANY($2)`, [id, from, to, ...s.params]);
        return (rowCount ?? 0) > 0 ? 'ok' : 'stale';
      } catch (err) {
        if ((err as { code?: string }).code === '23505' && IN_FLIGHT.includes(to)) return 'blocked';
        throw err;
      }
    },
    async liveMembers() { const { rows } = await db.query('SELECT * FROM prod_batch_members WHERE state = ANY($1)', [LIVE_MEMBER]); return rows.map(member); },
    async nonFinal() { const { rows } = await db.query('SELECT * FROM prod_batches WHERE status <> ALL($1)', [FINAL]); return rows.map(batch); },
  };
}
