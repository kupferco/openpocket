import { pool } from '../db.js';

// Orgs (plan 434): the owner of installations and projects. A user always has one.
export async function ensureOrg(userId: number): Promise<number> {
  const cur = await pool.query<{ default_org_id: string | null }>('SELECT default_org_id FROM users WHERE id = $1', [userId]);
  if (cur.rows[0]?.default_org_id) return Number(cur.rows[0].default_org_id);
  const u = await pool.query<{ login: string; name: string | null }>('SELECT login, name FROM users WHERE id = $1', [userId]);
  const login = u.rows[0]?.login ?? 'user';
  const slug = `${login.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'org'}-${userId}`;
  const o = await pool.query<{ id: string }>(
    `INSERT INTO orgs (slug, name, created_by) VALUES ($1,$2,$3) ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug RETURNING id`,
    [slug, u.rows[0]?.name ?? login, userId],
  );
  const id = Number(o.rows[0]!.id);
  await pool.query(`INSERT INTO org_members (org_id, user_id, role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING`, [id, userId]);
  await pool.query('UPDATE users SET default_org_id = $2 WHERE id = $1 AND default_org_id IS NULL', [userId, id]);
  return id;
}

export async function orgRole(orgId: number, userId: number): Promise<string | null> {
  const r = await pool.query<{ role: string }>(`SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2 AND status = 'active'`, [orgId, userId]);
  return r.rows[0]?.role ?? null;
}
