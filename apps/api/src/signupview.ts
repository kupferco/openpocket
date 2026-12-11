// The owner's view of new users and the limits (OP #727). Read-only; the numbers come from userlimitsdb.
import { pool } from './db.js';
import { getInstanceLimits, getKillSwitch, getLimits } from './userlimitsdb.js';

export interface SignupRow { id: number; login: string; createdAt: string; projects: number; tasksToday: number; limits: Awaited<ReturnType<typeof getLimits>> }

export async function signupView(days = 30, limit = 100) {
  const { rows } = await pool.query<{ id: string; login: string; created_at: Date; projects: string; tasks_today: string }>(
    `SELECT u.id, u.login, u.created_at,
            (SELECT count(*) FROM projects p WHERE p.user_id = u.id) AS projects,
            (SELECT count(*) FROM tasks t WHERE t.user_id = u.id AND t.created_at > now() - interval '24 hours') AS tasks_today
       FROM users u WHERE u.status = 'active' AND NOT u.is_test AND u.created_at > now() - ($1 || ' days')::interval
      ORDER BY u.id DESC LIMIT $2`, [String(Math.max(1, Math.min(365, Math.floor(days)))), Math.max(1, Math.min(500, Math.floor(limit)))]);
  const users: SignupRow[] = [];
  for (const r of rows) users.push({ id: Number(r.id), login: r.login, createdAt: r.created_at.toISOString(), projects: Number(r.projects), tasksToday: Number(r.tasks_today), limits: await getLimits(Number(r.id)) });
  const total = Number((await pool.query(`SELECT count(*) AS n FROM users WHERE status = 'active' AND NOT is_test`)).rows[0]?.n ?? 0);
  return { total, newInDays: days, users, instanceLimits: await getInstanceLimits(), killSwitch: await getKillSwitch() };
}
