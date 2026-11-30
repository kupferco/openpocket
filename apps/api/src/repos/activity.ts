import { pool } from '../db.js';
import { publish } from '../hub.js';

// The feed behind the web Activity page: one row per thing OpenPocket did or
// told the user. Pushed rows carry the exact notification wording.

export type ActivityKind =
  | 'started'
  | 'followup'
  | 'pr'
  | 'preview'
  | 'update'
  | 'staging'
  | 'live'
  | 'failed'
  | 'waiting'
  | 'manual'
  | 'info';

export interface Activity {
  id: number;
  at: string;
  kind: ActivityKind;
  title: string;
  body: string;
  pushed: boolean;
  projectId: number;
  projectName: string;
  taskId: number | null;
  taskTitle: string | null;
  taskState: string | null;
  link: string | null;
  prUrl: string | null;
  runUrl: string | null;
  previewUrl: string | null;
}

export interface NewActivity {
  projectId: number;
  taskId?: number | null;
  kind: ActivityKind;
  title: string;
  body?: string;
  link?: string | null;
  pushed?: boolean;
}

interface Row {
  id: string;
  at: Date;
  kind: ActivityKind;
  title: string;
  body: string;
  pushed: boolean;
  project_id: string;
  project_name: string;
  task_id: string | null;
  task_title: string | null;
  task_state: string | null;
  link: string | null;
  pr_url: string | null;
  run_url: string | null;
  preview_url: string | null;
}

export const mapActivity = (r: Row): Activity => ({
  id: Number(r.id),
  at: r.at.toISOString(),
  kind: r.kind,
  title: r.title,
  body: r.body,
  pushed: r.pushed,
  projectId: Number(r.project_id),
  projectName: r.project_name,
  taskId: r.task_id === null ? null : Number(r.task_id),
  taskTitle: r.task_title,
  taskState: r.task_state,
  link: r.link,
  prUrl: r.pr_url,
  runUrl: r.run_url,
  previewUrl: r.preview_url,
});

// Task states that count as "active" in the feed filter.
export const ACTIVE_STATES = ['queued', 'working', 'pr_open', 'preview_ready', 'on_staging'];

export async function addActivity(a: NewActivity): Promise<void> {
  await pool.query(
    `INSERT INTO activity (project_id, task_id, kind, title, body, link, pushed, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT user_id FROM projects WHERE id = $1))`,
    [a.projectId, a.taskId ?? null, a.kind, a.title, a.body ?? '', a.link ?? null, a.pushed ?? false],
  );
  publish({ type: 'activity', projectId: a.projectId, taskId: a.taskId ?? null });
}

export interface ListOptions {
  projectId?: number;
  taskId?: number;
  activeOnly?: boolean;
  before?: number; // activity id, for paging
  limit?: number;
  userId?: number;
}

const SELECT = `
  SELECT a.id, a.at, a.kind, a.title, a.body, a.pushed, a.project_id, p.name AS project_name,
         a.task_id, t.title AS task_title, t.state AS task_state, a.link,
         t.pr_url, t.run_url, CASE WHEN t.state IN ('merged', 'closed') THEN NULL ELSE t.preview_url END AS preview_url
  FROM activity a
  JOIN projects p ON p.id = a.project_id
  LEFT JOIN tasks t ON t.id = a.task_id`;

// Kept separate from the query run so the filters can be tested.
export function listQuery(o: ListOptions): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (cond: string, v: unknown) => {
    params.push(v);
    where.push(cond.replace('?', `$${params.length}`));
  };
  if (o.userId !== undefined) add('a.user_id = ?', o.userId);
  if (o.projectId !== undefined) add('a.project_id = ?', o.projectId);
  if (o.taskId !== undefined) add('a.task_id = ?', o.taskId);
  if (o.before !== undefined) add('a.id < ?', o.before);
  if (o.activeOnly) add('(t.state = ANY(?) OR t.run_active)', ACTIVE_STATES);
  params.push(Math.min(Math.max(o.limit ?? 50, 1), 200));
  const sql = `${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY a.id DESC LIMIT $${params.length}`;
  return { sql, params };
}

export async function listActivity(o: ListOptions = {}): Promise<Activity[]> {
  const { sql, params } = listQuery(o);
  const { rows } = await pool.query<Row>(sql, params);
  return rows.map(mapActivity);
}
