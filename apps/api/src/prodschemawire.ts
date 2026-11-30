import { pool } from './db.js';
import * as github from './github.js';
import { applyIfUnchanged, planSchema, type SchemaPlan } from './atlasplan.js';
import { atlasAvailable, cliAtlasRunner } from './atlasrun.js';
import { withNeon } from './neonconnect.js';
import { neonDeps } from './neonwire.js';
import { openWait, recordWait, resolveWaits } from './repos/waits.js';
import type { ProdSchemaPorts } from './prodschema.js';

/**
 * The production schema port for "Promote to production" (T32): plan and apply against the Neon `main` branch of
 * the project, desired schema read from `db/schema.sql` at the commit being promoted. Undefined (the feature check)
 * for a project without a Neon database, without Atlas, or without a schema file at that commit.
 */
export async function prodSchemaPort(project: { id: number; userId: number | null; repoOwner: string; repoName: string }, sha: string): Promise<ProdSchemaPorts | undefined> {
  if (!atlasAvailable()) return undefined;
  const { rows } = await pool.query<{ neon_project_id: string | null; neon_connection_id: string | null; user_id: string }>(
    'SELECT neon_project_id, neon_connection_id, user_id FROM projects WHERE id = $1', [project.id]);
  const r = rows[0];
  if (!r?.neon_project_id || !r.neon_connection_id) return undefined;
  const file = await github.getFile({ owner: project.repoOwner, name: project.repoName }, 'db/schema.sql', sha);
  if (!file?.text.trim()) return undefined;
  const neonProject = r.neon_project_id;
  const owner = Number(r.user_id);
  const conn = Number(r.neon_connection_id);
  // The production branch only: the primary one. The uri is fetched per call and never stored or logged.
  const mainUri = () => withNeon(neonDeps, owner, conn, async (api) => {
    const main = (await api.listBranches(neonProject)).find((b) => b.primary);
    if (!main) throw new Error('The Neon project has no production branch.');
    return api.connectionUri(neonProject, main.id, 'neondb', 'neondb_owner');
  });
  return {
    plan: async () => planSchema(cliAtlasRunner, await mainUri(), file.text),
    openWait: async () => {
      const w = await openWait(project.id, 'prod');
      return w && w.sha === sha ? { hash: w.planHash, approved: !!w.approvedAt } : null;
    },
    recordWait: async (p: SchemaPlan) => { await recordWait({ projectId: project.id, env: 'prod', sha, plan: p.sql, planHash: p.hash, runUrl: '' }); },
    applyIfUnchanged: async (hash) => {
      const a = await applyIfUnchanged(cliAtlasRunner, await mainUri(), file.text, hash);
      return a.kind;
    },
    resolveWait: async () => { await resolveWaits(project.id, 'prod'); },
  };
}
