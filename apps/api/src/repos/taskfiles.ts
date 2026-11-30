import { pool } from '../db.js';
import { latestFiles } from './rounds.js';
import { applyReport, effectiveFiles, type FileMode, type FileRow, type FileSource, type StoredFile } from '../filetrack.js';

// Postgres side of live file tracking (table task_files, filetrack.ts has the rules).

export async function listTaskFiles(taskId: number): Promise<(FileRow & { firstSeenAt: string; declaredAt: string | null })[]> {
  const { rows } = await pool.query<{ path: string; source: FileSource; first_seen_at: Date; released_at: Date | null; declared_at: Date | null }>(
    'SELECT path, source, first_seen_at, released_at, declared_at FROM task_files WHERE task_id = $1 ORDER BY first_seen_at, path',
    [taskId],
  );
  return rows.map((r) => ({ path: r.path, source: r.source, firstSeenAt: r.first_seen_at.toISOString(), releasedAt: r.released_at?.toISOString() ?? null, declaredAt: r.declared_at?.toISOString() ?? null }));
}

// Stores one report from the session; returns the paths that are new. A report revives released rows (the task runs again).
export async function reportFiles(taskId: number, incoming: string[], mode: FileMode, source: 'declared' | 'edit'): Promise<{ added: string[]; truncated: boolean }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialise reports of one task: the edit hook can fire several at once.
    await client.query('SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE', [taskId]);
    const cur = await client.query<{ path: string; source: FileSource }>("SELECT path, source FROM task_files WHERE task_id = $1 AND source <> 'pr'", [taskId]);
    const before: StoredFile[] = cur.rows;
    const res = applyReport(before, incoming, mode, source);
    const keep = new Set(res.files.map((f) => f.path));
    const gone = before.filter((f) => !keep.has(f.path)).map((f) => f.path);
    if (gone.length) await client.query('DELETE FROM task_files WHERE task_id = $1 AND path = ANY($2)', [taskId, gone]);
    for (const f of res.files) {
      await client.query(
        // declared_at is kept when the file is edited later, and only set for a file declared before any edit.
        `INSERT INTO task_files (task_id, path, source, declared_at) VALUES ($1, $2, $3, CASE WHEN $4::boolean THEN now() END)
         ON CONFLICT (task_id, path) DO UPDATE SET source = EXCLUDED.source, released_at = NULL,
           declared_at = COALESCE(task_files.declared_at, EXCLUDED.declared_at)`,
        [taskId, f.path, f.source, source === 'declared' && f.source === 'declared'],
      );
    }
    await client.query('COMMIT');
    return { added: res.added, truncated: res.truncated };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// The file list of each task for overlap: what it reported, else the PR's files (the old source).
export async function trackedFiles(taskIds: number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!taskIds.length) return out;
  const { rows } = await pool.query<{ task_id: string; path: string; source: FileSource; released_at: Date | null }>(
    'SELECT task_id, path, source, released_at FROM task_files WHERE task_id = ANY($1)',
    [taskIds],
  );
  const byTask = new Map<number, FileRow[]>();
  for (const r of rows) {
    const l = byTask.get(Number(r.task_id)) ?? [];
    l.push({ path: r.path, source: r.source, releasedAt: r.released_at?.toISOString() ?? null });
    byTask.set(Number(r.task_id), l);
  }
  const pr = await latestFiles(taskIds);
  for (const id of taskIds) out.set(id, effectiveFiles(byTask.get(id) ?? [], pr.get(id)).paths);
  return out;
}

// Marks the rows of finished tasks released (History only) and removes the rows of tasks that ended 14 days ago.
export async function purgeTaskFiles(keepDays = 14): Promise<number> {
  await pool.query(
    `UPDATE task_files f SET released_at = now() FROM tasks t
     WHERE t.id = f.task_id AND f.released_at IS NULL
       AND (t.state IN ('closed', 'failed', 'no_changes', 'stopped') OR (t.state = 'merged' AND t.prod_state = 'live'))`,
  );
  const { rowCount } = await pool.query(
    `DELETE FROM task_files f USING tasks t
     WHERE t.id = f.task_id AND t.run_active = FALSE
       AND t.state IN ('merged', 'closed', 'failed', 'no_changes', 'stopped')
       AND t.updated_at < now() - make_interval(days => $1)`,
    [keepDays],
  );
  return rowCount ?? 0;
}
