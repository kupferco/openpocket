import type { PoolClient } from 'pg';
import { pool } from '../db.js';
import type { BoardOverride } from '../featuremove.js';
import type { FeatureTaskFact, ReleaseEventKind, ReleaseState, ReleaseTaskState } from '../releases.js';
import { NOT_ARCHIVED_SQL } from '../releases.js';

export interface Release {
  id: number; projectId: number; number: number; title: string; state: ReleaseState; stage: string; branch: string;
  prNumber: number | null; headSha: string | null; stagingState: string | null; prodState: string | null;
  targetBranch: string | null; mergeSha: string | null; deploySha: string | null; goingOutAt: string | null; goOutRequestedAt: string | null; stagingRequestedAt: string | null; stagingMergeSha: string | null; qaByUserId: number | null; createdByUserId: number | null; qaAt: string | null; createdAt: string; runsMachine: string | null; runsAgent: string | null; previewChoice: string | null; boardOverride: BoardOverride | null;
}
export interface ReleaseTask { id: number; releaseId: number; taskId: number; state: ReleaseTaskState; mergeSha: string | null; mergedAt: string | null; position: number }
export interface ReleaseEvent { id: number; releaseId: number; kind: ReleaseEventKind; taskId: number | null; actorUserId: number | null; reason: string | null; body: string | null; createdAt: string }

type Q = Pick<PoolClient, 'query'>;
type Row = Record<string, any>;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const num = (v: string | number | null): number | null => (v === null ? null : Number(v));

function rel(r: Row): Release {
  return {
    id: Number(r.id), projectId: Number(r.project_id), number: r.number, title: r.title, state: r.state, stage: r.stage, branch: r.branch,
    prNumber: r.pr_number, headSha: r.head_sha, stagingState: r.staging_state, prodState: r.prod_state, targetBranch: r.target_branch,
    mergeSha: r.merge_sha, deploySha: r.deploy_sha, goingOutAt: iso(r.going_out_at), goOutRequestedAt: iso(r.go_out_requested_at), stagingRequestedAt: iso(r.staging_requested_at), stagingMergeSha: r.staging_merge_sha, qaByUserId: num(r.qa_by_user_id), createdByUserId: num(r.created_by_user_id), qaAt: iso(r.qa_at), createdAt: iso(r.created_at)!, runsMachine: r.runs_machine ?? null, runsAgent: r.runs_agent ?? null, previewChoice: r.preview_choice ?? null, boardOverride: (r.board_override as BoardOverride | null) ?? null,
  };
}
const rt = (r: Row): ReleaseTask => ({ id: Number(r.id), releaseId: Number(r.release_id), taskId: Number(r.task_id), state: r.state, mergeSha: r.merge_sha, mergedAt: iso(r.merged_at), position: r.position });
const ev = (r: Row): ReleaseEvent => ({ id: Number(r.id), releaseId: Number(r.release_id), kind: r.kind, taskId: num(r.task_id), actorUserId: num(r.actor_user_id), reason: r.reason, body: r.body, createdAt: iso(r.created_at)! });

export async function getRelease(id: number, q: Q = pool): Promise<Release | null> {
  const { rows } = await q.query('SELECT * FROM releases WHERE id = $1', [id]);
  return rows[0] ? rel(rows[0]) : null;
}

export async function releaseOfTask(taskId: number, q: Q = pool): Promise<Release | null> {
  const { rows } = await q.query('SELECT r.* FROM releases r JOIN tasks t ON t.release_id = r.id WHERE t.id = $1', [taskId]);
  return rows[0] ? rel(rows[0]) : null;
}

// Several people can create at once: the unique (project, number) index decides and the loser tries the next number.
export async function createRelease(projectId: number, title: string, opts: { userId?: number | null; branchFor: (n: number) => string; targetBranch?: string | null }): Promise<Release> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { rows } = await pool.query(
        `INSERT INTO releases (project_id, number, title, branch, created_by_user_id, target_branch)
         SELECT $1, COALESCE(MAX(number), 0) + 1, $2, '', $3, $4 FROM releases WHERE project_id = $1 RETURNING *`,
        [projectId, title, opts.userId ?? null, opts.targetBranch ?? null],
      );
      const upd = await pool.query('UPDATE releases SET branch = $2 WHERE id = $1 RETURNING *', [rows[0]!.id, opts.branchFor(rows[0]!.number)]);
      return rel(upd.rows[0]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505' && attempt < 3) continue;
      throw err;
    }
  }
}

/** Removes an empty feature. Its events go with it (cascade). The caller checks that no task is left (featurepage.ts deleteGate). */
export async function deleteRelease(id: number, q: Q = pool): Promise<boolean> {
  const { rowCount } = await q.query('DELETE FROM releases WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM release_tasks WHERE release_id = $1)', [id]);
  return (rowCount ?? 0) > 0;
}

type Patch = Partial<{ title: string; state: ReleaseState; stage: string; prNumber: number | null; headSha: string | null; stagingState: string | null; prodState: string | null; targetBranch: string | null; mergeSha: string | null; deploySha: string | null; goingOutAt: Date | null; goOutRequestedAt: Date | null; stagingRequestedAt: Date | null; stagingMergeSha: string | null; qaByUserId: number | null; qaAt: Date | null; runsMachine: string | null; runsAgent: string | null; previewChoice: string | null; boardOverride: BoardOverride | null }>;
const COLUMNS: Record<keyof Patch, string> = { title: 'title', state: 'state', stage: 'stage', prNumber: 'pr_number', headSha: 'head_sha', stagingState: 'staging_state', prodState: 'prod_state', targetBranch: 'target_branch', mergeSha: 'merge_sha', deploySha: 'deploy_sha', goingOutAt: 'going_out_at', goOutRequestedAt: 'go_out_requested_at', stagingRequestedAt: 'staging_requested_at', stagingMergeSha: 'staging_merge_sha', qaByUserId: 'qa_by_user_id', qaAt: 'qa_at', runsMachine: 'runs_machine', runsAgent: 'runs_agent', previewChoice: 'preview_choice', boardOverride: 'board_override' };

export async function updateRelease(id: number, patch: Patch, q: Q = pool): Promise<Release | null> {
  const sets: string[] = [];
  const vals: unknown[] = [id];
  for (const k of Object.keys(patch) as (keyof Patch)[]) {
    vals.push(patch[k]);
    sets.push(`${COLUMNS[k]} = $${vals.length}`);
  }
  if (!sets.length) return getRelease(id, q);
  const { rows } = await q.query(`UPDATE releases SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, vals);
  return rows[0] ? rel(rows[0]) : null;
}

/** Newest first. Every feature is listed (OP #696). */
export async function listReleases(projectId: number): Promise<Release[]> {
  const { rows } = await pool.query(`SELECT * FROM releases WHERE project_id = $1 ORDER BY number DESC`, [projectId]);
  return rows.map(rel);
}

/** Tasks per feature in one grouped query: the ones still in play (not closed, not archived) and how many of those are in the feature. */
export async function countReleaseTasks(releaseIds: number[]): Promise<Map<number, { total: number; in: number; notStarted: number }>> {
  const out = new Map<number, { total: number; in: number; notStarted: number }>();
  if (!releaseIds.length) return out;
  const { rows } = await pool.query(
    `SELECT rt.release_id, count(*) AS total, count(*) FILTER (WHERE rt.state = 'in_feature') AS in_feature,
            count(*) FILTER (WHERE t.state = 'backlog'
              OR (t.state IN ('awaiting', 'no_changes', 'failed', 'stopped') AND t.pr_number IS NULL AND t.updated_at < now() - interval '3 days'
                  AND (SELECT count(*) FROM release_tasks o WHERE o.release_id = rt.release_id) = 1)) AS not_started
       FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id
      WHERE rt.release_id = ANY($1) AND t.state <> 'closed' AND t.archive_override IS DISTINCT FROM 'archived'
      GROUP BY rt.release_id`, [releaseIds]);
  for (const r of rows) out.set(Number(r.release_id), { total: Number(r.total), in: Number(r.in_feature), notStarted: Number(r.not_started) });
  return out;
}

/** OP #778: the one "tasks of a feature": every task linked by `release_tasks` or by `tasks.release_id`, once each (`place` is null when only the second link exists). */
export async function featureTaskFacts(releaseIds: number[], q: Q = pool): Promise<Map<number, FeatureTaskFact[]>> {
  const out = new Map<number, FeatureTaskFact[]>();
  if (!releaseIds.length) return out;
  const { rows } = await q.query(
    `SELECT x.release_id, x.place, t.state, t.archive_override FROM (
        SELECT rt.release_id, rt.task_id, rt.state AS place FROM release_tasks rt
        UNION ALL
        SELECT t.release_id, t.id, NULL FROM tasks t WHERE t.release_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM release_tasks o WHERE o.task_id = t.id AND o.release_id = t.release_id)
      ) x JOIN tasks t ON t.id = x.task_id WHERE x.release_id = ANY($1)`, [releaseIds]);
  for (const r of rows) {
    const id = Number(r.release_id);
    (out.get(id) ?? out.set(id, []).get(id)!).push({ state: r.state as string, archiveOverride: (r.archive_override as string | null) ?? null, place: (r.place as ReleaseTaskState | null) ?? null });
  }
  return out;
}

/**
 * OP #768: the one definition of "the tasks of a feature". A task belongs to a feature by a `release_tasks` row (approved in or waiting)
 * or only by `tasks.release_id` (not approved in yet). SQL fragment giving the task ids; `releaseRef` is the release id expression.
 */
export function featureTaskIdsSql(releaseRef: string): string {
  return `(SELECT rt.task_id AS id FROM release_tasks rt WHERE rt.release_id = ${releaseRef} UNION SELECT t.id FROM tasks t WHERE t.release_id = ${releaseRef})`;
}

export async function listReleaseTasks(releaseId: number, q: Q = pool): Promise<ReleaseTask[]> {
  const { rows } = await q.query('SELECT * FROM release_tasks WHERE release_id = $1 ORDER BY position, id', [releaseId]);
  return rows.map(rt);
}

/** OP #791: the tasks of several features in one query (the Features list's Status column). */
export async function releaseTaskPlaces(releaseIds: number[], q: Q = pool): Promise<Map<number, { taskId: number; state: ReleaseTask['state'] }[]>> {
  const out = new Map<number, { taskId: number; state: ReleaseTask['state'] }[]>();
  if (!releaseIds.length) return out;
  const { rows } = await q.query('SELECT release_id, task_id, state FROM release_tasks WHERE release_id = ANY($1) ORDER BY position, id', [releaseIds]);
  for (const r of rows) out.set(Number(r.release_id), [...(out.get(Number(r.release_id)) ?? []), { taskId: Number(r.task_id), state: r.state }]);
  return out;
}

export async function getReleaseTask(taskId: number, q: Q = pool): Promise<ReleaseTask | null> {
  const { rows } = await q.query('SELECT * FROM release_tasks WHERE task_id = $1', [taskId]);
  return rows[0] ? rt(rows[0]) : null;
}

/** Puts a task in a feature as waiting. A task is in one feature at most, so this replaces an older membership. */
export async function addTaskToRelease(releaseId: number, projectId: number, taskId: number): Promise<ReleaseTask> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('DELETE FROM release_tasks WHERE task_id = $1', [taskId]);
    const { rows } = await c.query(
      `INSERT INTO release_tasks (release_id, project_id, task_id, position)
       SELECT $1, $2, $3, COALESCE(MAX(position), 0) + 1 FROM release_tasks WHERE release_id = $1 RETURNING *`,
      [releaseId, projectId, taskId],
    );
    await c.query('UPDATE tasks SET release_id = $2 WHERE id = $1', [taskId, releaseId]);
    await c.query('COMMIT');
    return rt(rows[0]);
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export async function removeTaskFromRelease(taskId: number): Promise<void> {
  await pool.query('DELETE FROM release_tasks WHERE task_id = $1', [taskId]);
  await pool.query('UPDATE tasks SET release_id = NULL WHERE id = $1', [taskId]);
}

/** Sets the task's state in its feature; `mergeSha` is only written when given (null clears it). */
export async function setReleaseTaskState(taskId: number, state: ReleaseTaskState, mergeSha?: string | null): Promise<ReleaseTask | null> {
  const { rows } = await pool.query(
    `UPDATE release_tasks SET state = $2, merge_sha = CASE WHEN $3::boolean THEN $4 ELSE merge_sha END,
       merged_at = CASE WHEN $2 = 'in_feature' THEN now() ELSE NULL END, updated_at = now()
     WHERE task_id = $1 RETURNING *`,
    [taskId, state, mergeSha !== undefined, mergeSha ?? null],
  );
  return rows[0] ? rt(rows[0]) : null;
}

export async function addReleaseEvent(e: { releaseId: number; projectId: number; kind: ReleaseEventKind; taskId?: number | null; actorUserId?: number | null; reason?: string | null; body?: string | null }): Promise<ReleaseEvent> {
  const { rows } = await pool.query(
    'INSERT INTO release_events (release_id, project_id, kind, task_id, actor_user_id, reason, body) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [e.releaseId, e.projectId, e.kind, e.taskId ?? null, e.actorUserId ?? null, e.reason ?? null, e.body ?? null],
  );
  return ev(rows[0]);
}

export async function listReleaseEvents(releaseId: number): Promise<ReleaseEvent[]> {
  const { rows } = await pool.query('SELECT * FROM release_events WHERE release_id = $1 ORDER BY id', [releaseId]);
  return rows.map(ev);
}

export async function releaseComments(releaseId: number): Promise<{ body: string; createdAt: string }[]> {
  const { rows } = await pool.query(`SELECT body, created_at FROM release_events WHERE release_id = $1 AND kind = 'comment' ORDER BY id`, [releaseId]);
  return rows.map((r: Row) => ({ body: r.body as string, createdAt: (r.created_at as Date).toISOString() }));
}

/**
 * Marks one feature as going out, in one statement, so a double tap or two instances start it once. It is not a lock on the
 * project: GitHub's production concurrency group serialises the deploys (OP #669).
 */
export async function claimGoingOut(releaseId: number): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE releases SET state = 'going_out', going_out_at = now(), updated_at = now() WHERE id = $1 AND state = 'open'`,
    [releaseId],
  );
  return (rowCount ?? 0) > 0;
}

/** The feature going out whose merge commit a prod deploy report names. */
export async function releaseByDeploySha(projectId: number, sha: string): Promise<Release | null> {
  const { rows } = await pool.query(`SELECT * FROM releases WHERE project_id = $1 AND deploy_sha = $2 AND state = 'going_out'`, [projectId, sha]);
  return rows[0] ? rel(rows[0]) : null;
}

/** Claims the staging slot in one statement (the partial unique index backs it): only when no other feature of the project holds it. */
export async function claimStagingSlot(releaseId: number, projectId: number): Promise<boolean> {
  try {
    const { rowCount } = await pool.query(
      `UPDATE releases SET staging_state = 'on_staging', staging_requested_at = NULL, updated_at = now()
       WHERE id = $1 AND state = 'open' AND (staging_state IS NULL OR staging_state = 'queued')
         AND NOT EXISTS (SELECT 1 FROM releases WHERE project_id = $2 AND staging_state = 'on_staging')`,
      [releaseId, projectId],
    );
    return (rowCount ?? 0) > 0;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return false; // someone else took it between the check and the write
    throw err;
  }
}

/** Every feature that holds a project's going-out lock (the sweep reads GitHub's result for each). */
export async function goingOutReleases(): Promise<Release[]> {
  const { rows } = await pool.query(`SELECT * FROM releases WHERE state = 'going_out' ORDER BY going_out_at`);
  return rows.map(rel);
}

/** Projects with a feature that asked to go out and has not started (waiting for checks or for an earlier one). */
export async function projectsWithQueuedReleases(): Promise<number[]> {
  const { rows } = await pool.query(`SELECT DISTINCT project_id FROM releases WHERE state = 'open' AND go_out_requested_at IS NOT NULL`);
  return rows.map((r: Row) => Number(r.project_id));
}

/** Projects with an open feature that has not asked to go out and has at least one task merged into it (OP #757: main is brought in early). */
export async function projectsWithOpenReleases(): Promise<number[]> {
  const { rows } = await pool.query(`SELECT DISTINCT r.project_id FROM releases r WHERE r.state = 'open' AND r.go_out_requested_at IS NULL AND EXISTS (SELECT 1 FROM release_tasks t WHERE t.release_id = r.id AND t.state = 'in_feature')`);
  return rows.map((r: Row) => Number(r.project_id));
}

/**
 * OP #669 backfill: open tasks with no feature (made while the old switch was off). One at a time under an advisory lock,
 * so two instances starting together make one feature for each task, and a second run finds nothing to do.
 */
export async function withBackfillLock<T>(fn: () => Promise<T>): Promise<T | null> {
  const c = await pool.connect();
  try {
    const { rows } = await c.query(`SELECT pg_try_advisory_lock(669001) AS ok`);
    if (!rows[0]?.ok) return null;
    try { return await fn(); } finally { await c.query(`SELECT pg_advisory_unlock(669001)`); }
  } finally { c.release(); }
}

/** Open tasks (not yet merged into their feature) whose pull request may still target the default branch: the retarget step checks each one. */
export async function openTaskPullsOnDefaultBranch(): Promise<number[]> {
  const { rows } = await pool.query(
    `SELECT t.id FROM tasks t JOIN release_tasks rt ON rt.task_id = t.id
      WHERE t.pr_number IS NOT NULL AND t.state IN ('pr_open','working','failed','stopped','awaiting','no_changes','awaiting_push') AND rt.state <> 'in_feature'
      ORDER BY t.id`);
  return rows.map((r: Row) => Number(r.id));
}

export async function openTasksWithoutRelease(): Promise<number[]> {
  const { rows } = await pool.query(
    `SELECT t.id FROM tasks t
      WHERE t.state NOT IN ('merged','closed','prod_queued') AND t.${NOT_ARCHIVED_SQL} AND t.release_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM release_tasks rt WHERE rt.task_id = t.id)
      ORDER BY t.id`);
  return rows.map((r: Row) => Number(r.id));
}

/** Tasks recorded as merged whose feature is still open (OP #730): the candidates for "merged only into the release branch". */
export async function mergedTasksInOpenFeatures(): Promise<{ taskId: number; releaseId: number }[]> {
  const { rows } = await pool.query(
    `SELECT t.id AS task_id, r.id AS release_id FROM tasks t JOIN releases r ON r.id = t.release_id
      WHERE t.state = 'merged' AND r.state = 'open' ORDER BY t.id`);
  return rows.map((x: Row) => ({ taskId: Number(x.task_id), releaseId: Number(x.release_id) }));
}
