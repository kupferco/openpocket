import pg from 'pg';
import { pool } from './db.js';
import { accessTokenFor, revokeConnection, saveConnection } from './repos/connections.js';
import { writeAudit } from './repos/audit.js';
import { NeonApi } from './neonapi.js';
import type { Deps } from './neonconnect.js';

// The real storage, audit, API and SQL behind neonconnect.ts.
export const neonDeps: Deps = {
  store: {
    save: async (userId, key, externalId) => ({ id: (await saveConnection(userId, 'neon', { accessToken: key, externalId, scopes: 'pasted-token' })).id }),
    token: (userId, id) => accessTokenFor(userId, id),
    revoke: (userId, id) => revokeConnection(userId, id),
  },
  audit: (userId, action, detail) => writeAudit(userId, 'user', action, detail),
  api: (key) => new NeonApi(key),
};

export async function runSqlOn(uri: string, sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: uri, ssl: { rejectUnauthorized: true } });
  try {
    await c.connect();
    await c.query(sql);
  } catch (err) {
    // The message can echo the connection string's host; keep only the SQL state.
    throw new Error(`Running SQL on the Neon branch failed${(err as { code?: string }).code ? ` (${(err as { code?: string }).code})` : ''}`);
  } finally {
    await c.end().catch(() => undefined);
  }
}

export async function saveDbState(projectId: number, connectionId: number, s: { neonProjectId: string; seedBranchId: string; stagingBranchId: string }): Promise<void> {
  await pool.query(
    `UPDATE projects SET neon_project_id = $2, neon_preview_seed_branch = NULLIF($3,''), neon_staging_branch = NULLIF($4,''), neon_connection_id = $5 WHERE id = $1`,
    [projectId, s.neonProjectId, s.seedBranchId, s.stagingBranchId, connectionId]);
}

export async function readDbState(projectId: number) {
  const { rows } = await pool.query<{ neon_project_id: string | null; neon_preview_seed_branch: string | null; neon_staging_branch: string | null; vercel_project_id: string | null; vercel_connection_id: string | null }>(
    `SELECT neon_project_id, neon_preview_seed_branch, neon_staging_branch, vercel_project_id, vercel_connection_id FROM projects WHERE id = $1`, [projectId]);
  return rows[0];
}
