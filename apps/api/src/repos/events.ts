import { pool } from '../db.js';
import { getInstanceLimits, getLimits } from '../userlimitsdb.js';

// Steps a running session reported about itself. See progress.ts for what
// they are used for.

export const KEEP_PER_TASK = 500;
export const KEEP_DAYS = 14;

export interface TaskEvent {
  id: number;
  taskId: number;
  runId: string;
  at: string;
  kind: 'start' | 'tool' | 'stop';
  tool: string;
  description: string;
  success: boolean;
  output: string;
}

interface Row {
  id: string;
  task_id: string;
  run_id: string;
  at: Date;
  kind: TaskEvent['kind'];
  tool: string;
  description: string;
  success: boolean;
  output: string;
}

const map = (r: Row): TaskEvent => ({
  id: Number(r.id),
  taskId: Number(r.task_id),
  runId: r.run_id,
  at: r.at.toISOString(),
  kind: r.kind,
  tool: r.tool,
  description: r.description,
  success: r.success,
  output: r.output,
});

async function progressKeep(taskId: number): Promise<number> {
  const r = await pool.query('SELECT user_id FROM tasks WHERE id = $1', [taskId]);
  return r.rows[0] ? (await getLimits(Number(r.rows[0].user_id))).progressPerTask : KEEP_PER_TASK;
}

export type NewEvent = Omit<TaskEvent, 'id'>;

export async function addEvent(e: NewEvent): Promise<void> {
  await pool.query(
    `INSERT INTO task_events (task_id, run_id, at, kind, tool, description, success, output, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, (SELECT user_id FROM tasks WHERE id = $1))`,
    [e.taskId, e.runId, e.at, e.kind, e.tool, e.description, e.success, e.output],
  );
  // Keep the newest events for this task: the user's limit (OP T18), 500 by default.
  const keep = await progressKeep(e.taskId);
  await pool.query(
    `DELETE FROM task_events
     WHERE task_id = $1
       AND id < COALESCE((SELECT id FROM task_events WHERE task_id = $1 ORDER BY id DESC OFFSET $2 LIMIT 1), 0)`,
    [e.taskId, keep - 1],
  );
}

// The newest `limit` events, oldest first; or, with `after`, everything newer
// than that id (for polling).
export async function listEvents(taskId: number, opts: { limit?: number; after?: number } = {}): Promise<TaskEvent[]> {
  const limit = opts.limit ?? 100;
  if (opts.after !== undefined) {
    const { rows } = await pool.query<Row>(
      'SELECT * FROM task_events WHERE task_id = $1 AND id > $2 ORDER BY id LIMIT $3',
      [taskId, opts.after, limit],
    );
    return rows.map(map);
  }
  const { rows } = await pool.query<Row>(
    'SELECT * FROM (SELECT * FROM task_events WHERE task_id = $1 ORDER BY id DESC LIMIT $2) e ORDER BY id',
    [taskId, limit],
  );
  return rows.map(map);
}

// When the session last reported a step for this task at or after `since`; null if none.
export async function lastEventAt(taskId: number, since: Date): Promise<Date | null> {
  const { rows } = await pool.query('SELECT max(at) AS at FROM task_events WHERE task_id = $1 AND at >= $2', [taskId, since]);
  return rows[0]?.at ?? null;
}

// Events of tasks that ended long ago.
export async function purgeOldEvents(): Promise<number> {
  const keepDays = (await getInstanceLimits()).progressKeepDays;
  const { rowCount } = await pool.query(
    `DELETE FROM task_events e USING tasks t
     WHERE t.id = e.task_id
       AND t.run_active = FALSE
       AND t.state IN ('merged', 'closed', 'failed', 'no_changes', 'stopped')
       AND t.updated_at < now() - make_interval(days => $1)`,
    [keepDays],
  );
  return rowCount ?? 0;
}
