import { pool } from '../db.js';

export interface TaskComment {
  id: number;
  taskId: number;
  author: string;
  text: string;
  createdAt: string;
}

interface Row { id: string; task_id: string; author: string; text: string; created_at: Date }
const map = (r: Row): TaskComment => ({ id: Number(r.id), taskId: Number(r.task_id), author: r.author, text: r.text, createdAt: r.created_at.toISOString() });

export async function listComments(taskId: number): Promise<TaskComment[]> {
  const { rows } = await pool.query<Row>('SELECT * FROM task_comments WHERE task_id = $1 ORDER BY id', [taskId]);
  return rows.map(map);
}

export async function addComment(taskId: number, text: string, author = 'owner', authorUserId: number | null = null): Promise<TaskComment> {
  const { rows } = await pool.query<Row>('INSERT INTO task_comments (task_id, author, text, author_user_id) VALUES ($1, $2, $3, $4) RETURNING *', [taskId, author, text, authorUserId]);
  return map(rows[0]!);
}

// Only a comment of this task: the id alone is never enough.
export async function deleteComment(taskId: number, id: number): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM task_comments WHERE id = $1 AND task_id = $2', [id, taskId]);
  return (rowCount ?? 0) > 0;
}
