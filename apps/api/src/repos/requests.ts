import { pool } from '../db.js';
import { describeBrief, describeTask, splitPlan, summarizeBrief } from '../request.js';

export type RequestKind = 'followup' | 'steer';
export type RequestStatus = 'queued' | 'starting' | 'ran' | 'not_started' | 'dropped';

export interface TaskRequest {
  id: number;
  kind: RequestKind;
  text: string;
  status: RequestStatus;
  createdAt: string;
  ranAt: string | null;
  roundN: number | null;
  runUrl: string | null;
  reason: string | null;
}

// Admin-only: briefs can mention personal data. Never pass these to a
// notification, an activity row or a public route.
export interface TaskRequests {
  summary: string | null;
  description: string | null;
  brief: string | null;
  followups: TaskRequest[];
}

// Never fails the caller: losing a history row must not fail a task.
export async function addRequest(taskId: number, kind: RequestKind, text: string, status: RequestStatus): Promise<number | null> {
  try {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO task_requests (task_id, kind, text, status, round_n, ran_at)
       VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'ran' THEN (SELECT MAX(n) FROM task_rounds WHERE task_id = $1) END,
               CASE WHEN $4 = 'ran' THEN now() END) RETURNING id`,
      [taskId, kind, text, status],
    );
    return Number(rows[0]!.id);
  } catch (err) {
    console.error('addRequest failed', err);
    return null;
  }
}

// The run for these was dispatched but GitHub has not shown it yet.
export async function markStarting(ids: number[]): Promise<void> {
  await setStatus(ids, `status = 'starting'`, ['queued']);
}

// A new run created after the dispatch exists: now, and only now, they ran.
export async function markRan(ids: number[], runUrl: string | null = null): Promise<void> {
  await setStatus(ids, `status = 'ran', ran_at = now(), run_url = $2, round_n = (SELECT MAX(n) FROM task_rounds WHERE task_id = task_requests.task_id)`, ['queued', 'starting'], runUrl);
}

export async function markNotStarted(ids: number[], reason: string): Promise<void> {
  await setStatus(ids, `status = 'not_started', reason = $2`, ['queued', 'starting'], reason.slice(0, 300));
}

async function setStatus(ids: number[], set: string, from: string[], arg: string | null = null): Promise<void> {
  if (ids.length === 0) return;
  try {
    await pool.query(`UPDATE task_requests SET ${set} WHERE id = ANY($1::bigint[]) AND status = ANY(${from.length ? `'{${from.join(',')}}'::text[]` : "'{}'"})`, arg === null && !set.includes('$2') ? [ids] : [ids, arg]);
  } catch (err) {
    console.error('request status failed', err);
  }
}

export async function removeRequest(id: number): Promise<void> {
  await pool.query('DELETE FROM task_requests WHERE id = $1', [id]).catch((err) => console.error('removeRequest failed', err));
}

export async function dropQueued(taskId: number): Promise<void> {
  try {
    await pool.query(`UPDATE task_requests SET status = 'dropped' WHERE task_id = $1 AND status = 'queued'`, [taskId]);
  } catch (err) {
    console.error('dropQueued failed', err);
  }
}

export async function saveBrief(taskId: number, brief: string): Promise<void> {
  try {
    await pool.query('UPDATE tasks SET brief = $2, request_summary = $3, description = $4 WHERE id = $1', [taskId, brief, summarizeBrief(brief) || null, describeBrief(brief) || null]);
  } catch (err) {
    console.error('saveBrief failed', err);
  }
}

export async function getRequests(taskId: number): Promise<TaskRequests> {
  const t = await pool.query<{ brief: string | null; request_summary: string | null; description: string | null }>('SELECT brief, request_summary, description FROM tasks WHERE id = $1', [taskId]);
  const { rows } = await pool.query<{
    id: string; kind: RequestKind; text: string; status: RequestStatus; created_at: Date; ran_at: Date | null; round_n: number | null; run_url: string | null; reason: string | null;
  }>(
    `SELECT q.id, q.kind, q.text, q.status, q.created_at, q.ran_at, q.round_n, COALESCE(q.run_url, r.run_url) AS run_url, q.reason
     FROM task_requests q LEFT JOIN task_rounds r ON r.task_id = q.task_id AND r.n = q.round_n
     WHERE q.task_id = $1 ORDER BY q.created_at, q.id`,
    [taskId],
  );
  return {
    summary: t.rows[0]?.request_summary ?? null,
    description: t.rows[0]?.description ?? null,
    brief: t.rows[0]?.brief ?? null,
    followups: rows.map((r) => ({
      id: Number(r.id), kind: r.kind, text: r.text, status: r.status, createdAt: r.created_at.toISOString(),
      ranAt: r.ran_at?.toISOString() ?? null, roundN: r.round_n, runUrl: r.run_url, reason: r.reason,
    })),
  };
}

// Tasks from before this existed: the plan holds the brief and dated
// follow-ups. An empty plan stays null and the page says "Brief not recorded".
// Safe to run on every start.
export async function backfillRequests(): Promise<number> {
  const { rows } = await pool.query<{ id: string; plan: string; created_at: Date }>(
    'SELECT id, plan, created_at FROM tasks WHERE brief IS NULL OR description IS NULL',
  );
  for (const t of rows) {
    const { brief, followups } = splitPlan(t.plan);
    if (!brief) continue;
    await pool.query(
      'UPDATE tasks SET brief = COALESCE(brief, $2), request_summary = COALESCE(request_summary, $3), description = COALESCE(description, $4) WHERE id = $1',
      [t.id, brief, summarizeBrief(brief) || null, describeTask(brief, followups.map((f) => f.text)) || null],
    );
    const have = await pool.query('SELECT 1 FROM task_requests WHERE task_id = $1 LIMIT 1', [t.id]);
    if (have.rowCount) continue;
    for (const f of followups) {
      await pool.query(
        `INSERT INTO task_requests (task_id, kind, text, status, created_at, ran_at, backfilled) VALUES ($1, 'followup', $2, 'ran', $3, $3, TRUE)`,
        [t.id, f.text, f.at],
      );
    }
  }
  return rows.length;
}

// After a follow-up went into a run: re-describe if it changed the scope.
export async function refreshDescription(taskId: number): Promise<void> {
  try {
    const t = await pool.query<{ brief: string | null }>('SELECT brief FROM tasks WHERE id = $1', [taskId]);
    const brief = t.rows[0]?.brief;
    if (!brief) return;
    const f = await pool.query<{ text: string }>(`SELECT text FROM task_requests WHERE task_id = $1 AND status = 'ran' ORDER BY created_at, id`, [taskId]);
    const description = describeTask(brief, f.rows.map((r) => r.text));
    if (description) await pool.query('UPDATE tasks SET description = $2 WHERE id = $1', [taskId, description]);
  } catch (err) {
    console.error('refreshDescription failed', err);
  }
}

// A one-line "what is this task" for notifications, if it fits.
export async function summaryFor(taskId: number): Promise<string | null> {
  const r = await pool.query<{ request_summary: string | null }>('SELECT request_summary FROM tasks WHERE id = $1', [taskId]).catch(() => null);
  return r?.rows[0]?.request_summary ?? null;
}
