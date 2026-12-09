import { pool } from '../db.js';
import type { Owner } from '../owners.js';

/** Users by id as owners (name, login, avatar). Unknown ids are left out. */
export async function loadOwners(ids: readonly (number | null | undefined)[]): Promise<Map<number, Owner>> {
  const list = [...new Set(ids.filter((x): x is number => typeof x === 'number'))];
  const out = new Map<number, Owner>();
  if (!list.length) return out;
  const { rows } = await pool.query('SELECT id, login, name, avatar_url FROM users WHERE id = ANY($1)', [list]).catch(() => ({ rows: [] as any[] }));
  for (const r of rows) out.set(Number(r.id), { id: Number(r.id), name: r.name ?? r.login, login: r.login, avatarUrl: r.avatar_url ?? null });
  return out;
}

/** Who created each task (task id -> user id). */
export async function taskOwnerIds(taskIds: readonly number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!taskIds.length) return out;
  const { rows } = await pool.query('SELECT id, COALESCE(created_by_user_id, user_id) AS owner FROM tasks WHERE id = ANY($1)', [taskIds]).catch(() => ({ rows: [] as any[] }));
  for (const r of rows) if (r.owner != null) out.set(Number(r.id), Number(r.owner));
  return out;
}

export async function taskOwnerId(taskId: number): Promise<number | null> { return (await taskOwnerIds([taskId])).get(taskId) ?? null; }
