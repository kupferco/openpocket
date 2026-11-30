import { pool } from '../db.js';

// Database changes an app's deploy pipeline stopped for, waiting for the owner.

export interface SchemaWait {
  id: number;
  projectId: number;
  env: string;
  sha: string;
  plan: string;
  planHash: string;
  runUrl: string | null;
  createdAt: string;
  approvedAt: string | null;
}

interface Row {
  id: string;
  project_id: string;
  env: string;
  sha: string;
  plan: string;
  plan_hash: string;
  run_url: string | null;
  created_at: Date;
  approved_at: Date | null;
}

const map = (r: Row): SchemaWait => ({
  id: Number(r.id),
  projectId: Number(r.project_id),
  env: r.env,
  sha: r.sha,
  plan: r.plan,
  planHash: r.plan_hash,
  runUrl: r.run_url,
  createdAt: r.created_at.toISOString(),
  approvedAt: r.approved_at?.toISOString() ?? null,
});

// One open wait per project and environment: a newer report replaces it.
export async function recordWait(w: {
  projectId: number;
  env: string;
  sha: string;
  plan: string;
  planHash: string;
  runUrl: string;
}): Promise<SchemaWait> {
  await resolveWaits(w.projectId, w.env);
  const { rows } = await pool.query<Row>(
    `INSERT INTO schema_waits (project_id, env, sha, plan, plan_hash, run_url, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, (SELECT user_id FROM projects WHERE id = $1)) RETURNING *`,
    [w.projectId, w.env, w.sha, w.plan, w.planHash, w.runUrl],
  );
  return map(rows[0]!);
}

export async function openWait(projectId: number, env: string): Promise<SchemaWait | null> {
  const { rows } = await pool.query<Row>(
    `SELECT * FROM schema_waits WHERE project_id = $1 AND env = $2 AND resolved_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [projectId, env],
  );
  return rows[0] ? map(rows[0]) : null;
}

export async function openWaits(projectId?: number, userId?: number): Promise<SchemaWait[]> {
  const { rows } = await pool.query<Row>(
    `SELECT * FROM schema_waits WHERE resolved_at IS NULL AND ($1::bigint IS NULL OR project_id = $1) AND ($2::bigint IS NULL OR user_id = $2)
     ORDER BY created_at DESC`,
    [projectId ?? null, userId ?? null],
  );
  return rows.map(map);
}

export async function markApproved(id: number): Promise<void> {
  await pool.query('UPDATE schema_waits SET approved_at = now() WHERE id = $1', [id]);
}

export async function resolveWaits(projectId: number, env: string): Promise<void> {
  await pool.query(
    'UPDATE schema_waits SET resolved_at = now() WHERE project_id = $1 AND env = $2 AND resolved_at IS NULL',
    [projectId, env],
  );
}
