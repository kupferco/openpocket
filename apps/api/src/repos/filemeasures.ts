import { pool } from '../db.js';
import { measureOverlaps, type ConflictRecord, type FileMeasures, type OverlapRecord, type OverlapTiming } from '../filemeasure.js';

// Postgres side of the file tracking measures (table file_events, filemeasure.ts has the rules).

// Records an overlap once, when it first appears; a later sighting of the same pair changes nothing.
export async function recordOverlap(projectId: number, a: number, b: number, kind: OverlapTiming, paths: string[]): Promise<void> {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  await pool.query(
    'INSERT INTO file_events (project_id, task_id, other_task_id, kind, paths) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (task_id, other_task_id) DO NOTHING',
    [projectId, lo, hi, kind, JSON.stringify(paths)],
  );
}

// Which of these tasks have a session that reported files (declared or edited).
export async function reportedTaskIds(taskIds: number[]): Promise<Set<number>> {
  if (!taskIds.length) return new Set();
  const { rows } = await pool.query<{ task_id: string }>("SELECT DISTINCT task_id FROM task_files WHERE task_id = ANY($1) AND source <> 'pr'", [taskIds]);
  return new Set(rows.map((r) => Number(r.task_id)));
}

// The numbers behind History: overlaps seen, conflicts that happened anyway, how files were declared. Last 12 weeks.
export async function fileMeasures(projectId?: number, userId?: number): Promise<FileMeasures> {
  const scope = '($1::bigint IS NULL OR t.project_id = $1) AND ($2::bigint IS NULL OR t.user_id = $2)';
  const args = [projectId ?? null, userId ?? null];
  const ev = await pool.query<{ task_id: string; other_task_id: string; kind: OverlapTiming; paths: string[]; finished: boolean }>(
    `SELECT e.task_id, e.other_task_id, e.kind, e.paths,
            NOT EXISTS (SELECT 1 FROM tasks x WHERE x.id IN (e.task_id, e.other_task_id) AND (x.run_active OR x.state IN ('queued','working'))) AS finished
     FROM file_events e JOIN tasks t ON t.id = e.task_id
     WHERE e.created_at > now() - interval '12 weeks' AND ${scope}`, args);
  const overlaps: OverlapRecord[] = ev.rows.map((r) => ({ taskId: Number(r.task_id), otherId: Number(r.other_task_id), timing: r.kind, paths: r.paths, finished: r.finished }));
  const cf = await pool.query<{ task_id: string; files: unknown }>(
    `SELECT r.task_id, r.conflict->'files' AS files FROM task_rounds r JOIN tasks t ON t.id = r.task_id
     WHERE r.kind = 'conflict' AND r.started_at > now() - interval '12 weeks' AND ${scope}`, args);
  const conflicts: ConflictRecord[] = cf.rows.map((r) => ({ taskId: Number(r.task_id), files: Array.isArray(r.files) ? (r.files as string[]) : [] }));
  const tf = await pool.query<{ task_id: string; path: string }>(
    `SELECT f.task_id, f.path FROM task_files f JOIN tasks t ON t.id = f.task_id
     WHERE f.source <> 'pr' AND t.created_at > now() - interval '12 weeks' AND ${scope}`, args);
  const reported = new Map<number, string[]>();
  for (const r of tf.rows) reported.set(Number(r.task_id), [...(reported.get(Number(r.task_id)) ?? []), r.path]);
  const d = await pool.query<{ tasks: string; never: string; edited: string; first: string }>(
    `SELECT count(*) AS tasks,
            count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM task_files f WHERE f.task_id = t.id AND f.source <> 'pr')) AS never,
            coalesce(sum((SELECT count(*) FROM task_files f WHERE f.task_id = t.id AND f.source = 'edit')), 0) AS edited,
            coalesce(sum((SELECT count(*) FROM task_files f WHERE f.task_id = t.id AND f.source = 'edit' AND f.declared_at IS NOT NULL)), 0) AS first
     FROM tasks t WHERE t.created_at > now() - interval '12 weeks' AND t.task_type = 'change' AND t.pr_number IS NOT NULL AND ${scope}`, args);
  const x = d.rows[0]!;
  return measureOverlaps(overlaps, conflicts, reported, { tasks: Number(x.tasks), neverReported: Number(x.never), edited: Number(x.edited), declaredFirst: Number(x.first) });
}
