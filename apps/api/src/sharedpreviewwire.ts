import { pool } from './db.js';
import { config } from './config.js';
import { registerHandler, pgJobStore } from './jobstore.js';
import { encrypt, decrypt } from './crypto.js';
import { withNeon } from './neonconnect.js';
import { neonDeps, readDbState } from './neonwire.js';
import { atlasAvailable, cliAtlasRunner } from './atlasrun.js';
import { applyToPreview } from './atlasplan.js';
import * as github from './github.js';
import { withDatabase } from './previewdb.js';
import { previewDatabaseSource, type PreviewDatabaseSource, type PreviewDatabaseTask } from './taskrules.js';
import { ensureShared, ensureTaskBranch, migrateShared, resetShared, sharedDatabaseName, SHARED_BRANCH, type SharedPorts } from './sharedpreview.js';

// Production wiring of sharedpreview.ts (OP #552): jobs that make the shared preview database and the database tasks' own
// copies, apply main's schema after a database task goes Live, and reset the shared data on request. A project without Neon
// (and without PREVIEW_DATABASE_URL) is skipped, never an error: its slots just run without a database url from here.

async function neonLink(projectId: number) {
  const s = await readDbState(projectId);
  if (!s?.neon_project_id || !s.neon_preview_seed_branch) return null;
  const { rows } = await pool.query<{ user_id: string; neon_connection_id: string | null }>('SELECT user_id, neon_connection_id FROM projects WHERE id = $1', [projectId]);
  if (!rows[0]?.neon_connection_id) return null;
  return { neonProject: s.neon_project_id, userId: Number(rows[0].user_id), neonConn: Number(rows[0].neon_connection_id) };
}

async function withPorts<T>(projectId: number, fn: (p: SharedPorts) => Promise<T>): Promise<T | null> {
  const l = await neonLink(projectId);
  if (!l) return null;
  return withNeon(neonDeps, l.userId, l.neonConn, async (neon) => fn({
    listBranches: () => neon.listBranches(l.neonProject),
    createBranch: (name, parent) => neon.createBranch(l.neonProject, name, parent),
    deleteBranch: (b) => neon.deleteBranch(l.neonProject, b),
    connectionUri: (id) => neon.connectionUri(l.neonProject, id, 'neondb', 'neondb_owner'),
  }));
}

async function store(projectId: number, taskId: number | null, branch: string, uri: string): Promise<void> {
  await pool.query(
    `INSERT INTO preview_databases (project_id, task_id, branch, uri_enc) VALUES ($1,$2,$3,$4)
     ON CONFLICT (project_id, COALESCE(task_id, 0)) DO UPDATE SET branch = EXCLUDED.branch, uri_enc = EXCLUDED.uri_enc, updated_at = now()`,
    [projectId, taskId, branch, encrypt(uri)]);
}

export async function previewDbUrl(projectId: number, taskId: number | null): Promise<string | null> {
  const r = (await pool.query<{ uri_enc: string }>('SELECT uri_enc FROM preview_databases WHERE project_id = $1 AND COALESCE(task_id, 0) = COALESCE($2::bigint, 0)', [projectId, taskId])).rows[0];
  if (!r) return null;
  try { return decrypt(r.uri_enc); } catch { return null; }
}

// `<app>_preview` on the preview database server, for a project without Neon.
async function ensureSqlShared(projectId: number): Promise<string | null> {
  if (!config.previewDatabaseUrl) return null;
  const p = (await pool.query<{ repo_name: string }>('SELECT repo_name FROM projects WHERE id = $1', [projectId])).rows[0];
  if (!p) return null;
  const name = sharedDatabaseName(p.repo_name);
  const { Pool } = await import('pg');
  const admin = new Pool({ connectionString: config.previewDatabaseUrl, max: 1 });
  try {
    const have = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!have.rowCount) await admin.query(`CREATE DATABASE "${name}"`);
  } finally { await admin.end(); }
  return withDatabase(config.previewDatabaseUrl, name);
}

// The facts the source rule reads (taskrules.ts previewDatabaseSource); the choice itself is made there, nowhere else.
export async function databaseSourceFor(projectId: number, task: PreviewDatabaseTask = {}): Promise<PreviewDatabaseSource> {
  const neonConnected = (await neonLink(projectId).catch(() => null)) !== null;
  return previewDatabaseSource({ neonConnected }, task, { previewDatabaseUrl: !!config.previewDatabaseUrl });
}

export interface DbJob { projectId: number; taskId: number | null }
export const queuePreviewDatabase = (j: DbJob): Promise<void> =>
  pgJobStore.enqueue({ kind: 'preview.db.ensure', payload: { ...j }, runAt: Date.now(), dedupeKey: `preview.db:${j.projectId}:${j.taskId ?? 0}` }).then(() => undefined);

registerHandler('preview.db.ensure', async (payload) => {
  const projectId = Number(payload.projectId);
  const taskId = payload.taskId == null ? null : Number(payload.taskId);
  if (taskId === null) {
    const r = await withPorts(projectId, (p) => ensureShared(p));
    if (r) return void (await store(projectId, null, r.branch, r.uri));
    const sql = await ensureSqlShared(projectId);
    if (sql) await store(projectId, null, 'shared', sql);
    return;
  }
  const t = (await pool.query<{ pr_number: number | null; branch: string }>('SELECT pr_number, branch FROM tasks WHERE id = $1 AND project_id = $2', [taskId, projectId])).rows[0];
  if (!t?.pr_number) return;
  const r = await withPorts(projectId, (p) => ensureTaskBranch(p, t.pr_number!));
  if (!r) return;
  await store(projectId, taskId, r.branch, r.uri);
  // The task's own schema goes onto its copy (same as the PR preview path).
  if (atlasAvailable()) {
    const repo = (await pool.query<{ repo_owner: string; repo_name: string }>('SELECT repo_owner, repo_name FROM projects WHERE id = $1', [projectId])).rows[0];
    const file = repo ? await github.getFile({ owner: repo.repo_owner, name: repo.repo_name }, 'db/schema.sql', t.branch) : null;
    if (file?.text.trim()) await applyToPreview(cliAtlasRunner, r.uri, file.text);
  }
});

// After a database task goes Live: main's schema onto the shared copy.
export const queueSharedMigrate = (projectId: number, approvedHash?: string | null): Promise<void> =>
  pgJobStore.enqueue({ kind: 'preview.db.migrate', payload: { projectId, approvedHash: approvedHash ?? null }, runAt: Date.now(), dedupeKey: `preview.db.migrate:${projectId}` }).then(() => undefined);

registerHandler('preview.db.migrate', async (payload) => {
  const projectId = Number(payload.projectId);
  const uri = await previewDbUrl(projectId, null);
  if (!uri || !atlasAvailable()) return;
  const repo = (await pool.query<{ repo_owner: string; repo_name: string }>('SELECT repo_owner, repo_name FROM projects WHERE id = $1', [projectId])).rows[0];
  if (!repo) return;
  const file = await github.getFile({ owner: repo.repo_owner, name: repo.repo_name }, 'db/schema.sql', 'main');
  const r = await migrateShared(cliAtlasRunner, uri, file?.text ?? '', typeof payload.approvedHash === 'string' ? payload.approvedHash : null);
  const pending = r.kind === 'asks' ? JSON.stringify({ hash: r.plan.hash, lines: r.plan.lines, destructive: r.plan.destructive }) : null;
  await pool.query(`UPDATE preview_databases SET pending_plan = $2::jsonb, migrated_at = CASE WHEN $3::boolean THEN now() ELSE migrated_at END, updated_at = now() WHERE project_id = $1 AND task_id IS NULL`,
    [projectId, pending, r.kind === 'applied' || r.kind === 'noop']);
});

// Reset preview data (web, MCP): the shared copy is recreated from the seed. Slots pick the new url up from the next heartbeat.
export async function resetPreviewData(projectId: number, requested: boolean): Promise<{ ok: boolean; note: string }> {
  const r = await withPorts(projectId, (p) => resetShared(p, { requested }));
  if (!r) return { ok: false, note: 'This project has no Neon preview seed, so there is no shared preview data to reset.' };
  if (r.ok && r.uri) { await store(projectId, null, SHARED_BRANCH, r.uri); await pool.query('UPDATE preview_databases SET pending_plan = NULL WHERE project_id = $1 AND task_id IS NULL', [projectId]); }
  return { ok: r.ok, note: r.note };
}

export async function previewDataStatus(projectId: number): Promise<{ present: boolean; branch: string | null; migratedAt: string | null; pending: { hash: string; lines: string[]; destructive: string[] } | null }> {
  const r = (await pool.query<{ branch: string; migrated_at: Date | null; pending_plan: { hash: string; lines: string[]; destructive: string[] } | null }>(
    'SELECT branch, migrated_at, pending_plan FROM preview_databases WHERE project_id = $1 AND task_id IS NULL', [projectId])).rows[0];
  return { present: !!r, branch: r?.branch ?? null, migratedAt: r?.migrated_at?.toISOString() ?? null, pending: r?.pending_plan ?? null };
}
