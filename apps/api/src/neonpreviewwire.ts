import { pool } from './db.js';
import { registerHandler, pgJobStore } from './jobstore.js';
import { isOpenState } from './gates.js';
import { withNeon } from './neonconnect.js';
import { neonDeps, readDbState } from './neonwire.js';
import { withVercel } from './vercelconnect.js';
import { vercelDeps } from './vercelwire.js';
import * as github from './github.js';
import { applyIfUnchanged, applyToPreview, planSchema } from './atlasplan.js';
import type { StagingDb } from './putonstaging.js';
import { atlasAvailable, cliAtlasRunner } from './atlasrun.js';
import { createPreviewDb, deletePreviewDb, reconcileOrphans, recreateStaging, type PreviewPorts } from './neonpreview.js';

// Production wiring of neonpreview.ts: jobs that create and delete a preview's Neon branch, the
// orphan sweep and the staging reset. Needs the project's Neon and Vercel links; a project without
// them is skipped (the feature check), never an error.

async function link(projectId: number) {
  const s = await readDbState(projectId);
  if (!s?.neon_project_id || !s.neon_preview_seed_branch || !s.vercel_project_id || !s.vercel_connection_id) return null;
  const { rows } = await pool.query<{ user_id: string; neon_connection_id: string | null; vercel_team_id: string | null }>(
    'SELECT user_id, neon_connection_id, vercel_team_id FROM projects WHERE id = $1', [projectId]);
  const r = rows[0];
  if (!r?.neon_connection_id) return null;
  return { neonProject: s.neon_project_id, vercelProject: s.vercel_project_id, userId: Number(r.user_id), neonConn: Number(r.neon_connection_id), vercelConn: Number(s.vercel_connection_id), teamId: r.vercel_team_id ?? undefined };
}

type Link = NonNullable<Awaited<ReturnType<typeof link>>>;

// Runs fn with ports bound to one project. The Neon database and role are Neon's defaults (neonconnect).
async function withPorts<T>(l: Link, fn: (p: PreviewPorts) => Promise<T>): Promise<T> {
  return withNeon(neonDeps, l.userId, l.neonConn, async (neon) => withVercel(vercelDeps, l.userId, l.vercelConn, l.teamId, async (vercel) => {
    const db = { database: 'neondb', role: 'neondb_owner' };
    const ports: PreviewPorts = {
      listBranches: () => neon.listBranches(l.neonProject),
      createBranch: (name, parent) => neon.createBranch(l.neonProject, name, parent),
      deleteBranch: (b) => neon.deleteBranch(l.neonProject, b),
      connectionUri: (id) => neon.connectionUri(l.neonProject, id, db.database, db.role),
      setBranchUrl: (g, u) => vercel.setScopedEnv(l.vercelProject, 'DATABASE_URL', u, 'preview', g),
      deleteBranchUrl: async (g) => { await vercel.deleteBranchEnv(l.vercelProject, 'DATABASE_URL', g); },
      setStagingUrl: (u) => vercel.setScopedEnv(l.vercelProject, 'DATABASE_URL', u, 'preview', 'main'),
      recordBranch: async (taskId, name) => { await pool.query('UPDATE tasks SET neon_branch = $2 WHERE id = $1', [taskId, name]); },
    };
    return fn(ports);
  }));
}

export interface PreviewJob { projectId: number; pr: number; gitBranch: string; taskId?: number | null }

/** Called from the PR webhook: opened/reopened makes the branch, closed removes it. Retried by the job runner. */
export async function queuePreviewDb(action: 'open' | 'close', j: PreviewJob): Promise<void> {
  // One key per PR: an open and a close for the same PR replace each other, the latest wins.
  await pgJobStore.enqueue({ kind: action === 'open' ? 'neon.preview.create' : 'neon.preview.delete', payload: { ...j }, runAt: Date.now(), dedupeKey: `neon.preview:${j.projectId}:${j.pr}` });
}

const asJob = (p: Record<string, unknown>): PreviewJob => ({ projectId: Number(p.projectId), pr: Number(p.pr), gitBranch: String(p.gitBranch), taskId: p.taskId == null ? null : Number(p.taskId) });

registerHandler('neon.preview.create', async (payload) => {
  const j = asJob(payload);
  const l = await link(j.projectId);
  if (!l) return;
  const r = await withPorts(l, (p) => createPreviewDb(p, j));
  await planPreview(j, r.uri);
});

// T29: the schema in the PR's db/schema.sql is applied to the preview branch on creation and on each push.
// Without the Atlas setup (ATLAS_DEV_URL) or a db/schema.sql this is skipped, and the preview keeps the seed schema.
async function planPreview(j: PreviewJob, uri: string): Promise<void> {
  if (!atlasAvailable()) return;
  const { rows } = await pool.query<{ repo_owner: string; repo_name: string }>('SELECT repo_owner, repo_name FROM projects WHERE id = $1', [j.projectId]);
  if (!rows[0]) return;
  const file = await github.getFile({ owner: rows[0].repo_owner, name: rows[0].repo_name }, 'db/schema.sql', j.gitBranch);
  if (file?.text.trim()) await applyToPreview(cliAtlasRunner, uri, file.text);
}
registerHandler('neon.preview.delete', async (payload) => {
  const j = asJob(payload);
  const l = await link(j.projectId);
  if (!l) return;
  await withPorts(l, (p) => deletePreviewDb(p, j));
});

/** Sweep: delete preview branches whose pull request is not open any more. */
export async function reconcilePreviewDbs(): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM projects WHERE neon_project_id IS NOT NULL AND neon_preview_seed_branch IS NOT NULL`);
  let n = 0;
  for (const pr of rows) {
    const projectId = Number(pr.id);
    const l = await link(projectId);
    if (!l) continue;
    const { rows: ts } = await pool.query<{ pr_number: number; branch: string; state: string; prod_state: string | null }>(
      'SELECT pr_number, branch, state, prod_state FROM tasks WHERE project_id = $1 AND pr_number IS NOT NULL', [projectId]);
    const open = new Set(ts.filter((t) => isOpenState(t.state, t.prod_state)).map((t) => Number(t.pr_number)));
    const branchOf = new Map(ts.map((t) => [Number(t.pr_number), t.branch]));
    n += (await withPorts(l, (p) => reconcileOrphans(p, open, async (x) => branchOf.get(x) ?? null))).length;
  }
  return n;
}

/** Request-only reset of the staging data (web button, MCP `reset_staging_data`). */
export async function resetStagingDb(projectId: number, requested: boolean): Promise<{ ok: boolean; note: string } | null> {
  const l = await link(projectId);
  if (!l) return null;
  return withPorts(l, (p) => recreateStaging(p, { requested }));
}

/**
 * The staging database port for "Put it on staging" (T30): the Atlas plan for the Neon `staging` branch from the
 * PR branch's db/schema.sql. Undefined (the feature check) without a Neon link, a staging branch, Atlas or a schema file.
 */
export async function stagingDbPort(projectId: number, ref: string): Promise<StagingDb | undefined> {
  const l = await link(projectId);
  const s = await readDbState(projectId);
  if (!l || !s?.neon_staging_branch || !atlasAvailable()) return undefined;
  const { rows } = await pool.query<{ repo_owner: string; repo_name: string }>('SELECT repo_owner, repo_name FROM projects WHERE id = $1', [projectId]);
  if (!rows[0]) return undefined;
  const file = await github.getFile({ owner: rows[0].repo_owner, name: rows[0].repo_name }, 'db/schema.sql', ref);
  if (!file?.text.trim()) return undefined;
  const stagingUri = () => withPorts(l, (p) => p.connectionUri(s.neon_staging_branch!));
  return {
    plan: async () => planSchema(cliAtlasRunner, await stagingUri(), file.text),
    apply: async (hash) => (await applyIfUnchanged(cliAtlasRunner, await stagingUri(), file.text, hash)).kind === 'changed' ? 'changed' : 'applied',
    reset: async () => { await resetStagingDb(projectId, true); },
  };
}
