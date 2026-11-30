import { pool } from '../db.js';
import type { ChangeType } from '../changetype.js';
import { backfillKind } from '../kind.js';

// Gives every task without a kind one. Idempotent: only rows with no kind are touched.
// Moves no task between stages and sends nothing.
export async function backfillKinds(): Promise<number> {
  const { rows } = await pool.query<{ id: string; task_type: 'change' | 'planning' | null; change_type: ChangeType | null; change_also: string[] | null; has_preview: boolean }>(
    `SELECT t.id, t.task_type, t.change_type, t.change_also, p.has_preview
       FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.kind IS NULL`,
  );
  for (const r of rows) {
    const k = backfillKind({ taskType: r.task_type ?? 'change', changeType: r.change_type, changeAlso: r.change_also ?? [], hasPreview: r.has_preview });
    await pool.query(`UPDATE tasks SET kind = $2, kind_source = $3, kind_also = $4 WHERE id = $1 AND kind IS NULL`, [r.id, k.kind, k.source, k.also]);
  }
  return rows.length;
}
