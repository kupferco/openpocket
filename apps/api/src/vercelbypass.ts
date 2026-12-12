// Vercel deployment protection for preview routes (OP #799, plan #781 Q5). A preview behind protection answers the Worker with a sign-in page;
// the project's automation bypass secret fixes that. The secret is derived (previewroute.ts `vercelBypassSecret`), never stored, and set on the
// Vercel project once per process, best effort: a project without a Vercel link just has no protection to get past.
import { pool } from './db.js';
import { accessTokenFor } from './repos/connections.js';
import { VercelApi } from './vercelapi.js';

const done = new Set<string>();
export async function vercelBypassFor(projectId: number, secret: string): Promise<void> {
  const r = (await pool.query<{ user_id: string; vercel_project_id: string | null; vercel_connection_id: string | null; vercel_team_id: string | null }>(
    'SELECT user_id, vercel_project_id, vercel_connection_id, vercel_team_id FROM projects WHERE id = $1', [projectId])).rows[0];
  if (!r?.vercel_project_id || !r.vercel_connection_id) return;
  const key = `${r.vercel_project_id}:${secret}`;
  if (done.has(key)) return;
  const token = await accessTokenFor(Number(r.user_id), Number(r.vercel_connection_id));
  if (!token) return;
  await new VercelApi(token, r.vercel_team_id ?? undefined).setProtectionBypass(r.vercel_project_id, secret);
  done.add(key);
}
