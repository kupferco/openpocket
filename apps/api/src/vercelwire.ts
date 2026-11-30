import { pool } from './db.js';
import { accessTokenFor, revokeConnection, saveConnection } from './repos/connections.js';
import { writeAudit } from './repos/audit.js';
import { VercelApi } from './vercelapi.js';
import type { Deps } from './vercelconnect.js';

// The real storage, audit and API behind vercelconnect.ts.
export const vercelDeps: Deps = {
  store: {
    save: async (userId, token, externalId) => ({ id: (await saveConnection(userId, 'vercel', { accessToken: token, externalId, scopes: 'pasted-token' })).id }),
    token: (userId, id) => accessTokenFor(userId, id),
    revoke: (userId, id) => revokeConnection(userId, id),
  },
  audit: (userId, action, detail) => writeAudit(userId, 'user', action, detail),
  api: (token, teamId) => new VercelApi(token, teamId),
};

export async function linkProjectRow(projectId: number, vercelProjectId: string, connectionId: number): Promise<void> {
  await pool.query(`UPDATE projects SET vercel_project_id = $2, vercel_connection_id = $3 WHERE id = $1`, [projectId, vercelProjectId, connectionId]);
}

// OP T26: what ensureEnvironments found, kept on the project.
export async function saveEnvironments(projectId: number, r: { stagingSubdomain: string; productionBranch: string; state: unknown }): Promise<void> {
  await pool.query(`UPDATE projects SET staging_subdomain = $2, production_branch = $3, environments = $4 WHERE id = $1`,
    [projectId, r.stagingSubdomain, r.productionBranch, JSON.stringify(r.state)]);
}

// OP T34: the custom domain fields on the project.
export const domainStore = (projectId: number) => ({
  async save(p: { customDomain: string | null; state: string | null; stagingSubdomain?: string | null; instructions: unknown[] | null }): Promise<void> {
    await pool.query(
      `UPDATE projects SET custom_domain = $2, custom_domain_state = $3, custom_domain_instructions = $4,
         staging_subdomain = CASE WHEN $5::boolean THEN $6 ELSE staging_subdomain END WHERE id = $1`,
      [projectId, p.customDomain, p.state, p.instructions ? JSON.stringify(p.instructions) : null, p.stagingSubdomain !== undefined, p.stagingSubdomain ?? null]);
  },
});
