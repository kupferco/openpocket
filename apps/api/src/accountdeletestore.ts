import { pool } from './db.js';
import { notify } from './notify.js';
import { config } from './config.js';
import { sign } from './crypto.js';
import { listTasks, updateTask } from './repos/tasks.js';
import { stopTask } from './service.js';
import { pgAccountStore } from './accountstore.js';
import { providerRevoke } from './accountwire.js';
import { pgJobStore } from './jobstore.js';
import type { DeleteDeps, DeleteStore } from './accountdelete.js';

export const pgDeleteStore: DeleteStore = {
  async begin(userId) {
    const r = await pool.query<{ github_id: string | null; login: string }>(`UPDATE users SET status = 'deleting' WHERE id = $1 AND status IN ('active','deleting') RETURNING github_id, login`, [userId]);
    return r.rows[0] ? { githubId: r.rows[0].github_id ? Number(r.rows[0].github_id) : null, login: r.rows[0].login } : null;
  },
  async tombstone(hash) {
    await pool.query('INSERT INTO user_tombstones (github_id_hash) VALUES ($1) ON CONFLICT DO NOTHING', [hash]);
  },
  async memberships(userId) {
    const r = await pool.query<{ org_id: string; name: string; role: string; others: string; owners: string }>(
      `SELECT m.org_id, o.name, m.role,
              (SELECT count(*) FROM org_members x WHERE x.org_id = m.org_id AND x.user_id <> m.user_id AND x.status = 'active') AS others,
              (SELECT count(*) FROM org_members x WHERE x.org_id = m.org_id AND x.user_id <> m.user_id AND x.status = 'active' AND x.role = 'owner') AS owners
       FROM org_members m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = $1 AND m.status = 'active'`, [userId]);
    return r.rows.map((x) => ({ orgId: Number(x.org_id), name: x.name, role: x.role, otherMembers: Number(x.others), otherOwners: Number(x.owners) }));
  },
  async stopWork(userId) {
    for (const t of await listTasks({ userId, activeOnly: true, limit: 500 })) {
      try { if (t.runActive) await stopTask(t.id); } catch { /* finished on its own */ }
      await updateTask(t.id, { runActive: false }).catch(() => undefined);
    }
  },
  async confirmOnce(userId) {
    const r = await pool.query(`UPDATE users SET deletion_notified_at = now() WHERE id = $1 AND deletion_notified_at IS NULL`, [userId]);
    if ((r.rowCount ?? 0) > 0) await notify('Your OpenPocket account is being deleted', 'Your tokens are revoked and your OpenPocket data is being removed. Your GitHub repos, Vercel projects and Neon databases are not touched.', config.publicUrl || undefined, userId);
  },
  async leaveOrg(userId, orgId) {
    await pool.query(`UPDATE org_members SET status = 'removed', removed_at = now() WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
  },
  async deleteOrg(orgId) {
    await pool.query('DELETE FROM github_installations WHERE org_id = $1', [orgId]);
    await pool.query('DELETE FROM projects WHERE org_id = $1', [orgId]); // cascades to tasks, rounds, events, comments
    await pool.query('DELETE FROM orgs WHERE id = $1', [orgId]);
  },
  async assets(userId) {
    const r = await pool.query<{ repo_owner: string; repo_name: string; vercel_project_id: string | null; neon_project_id: string | null }>(
      'SELECT repo_owner, repo_name, vercel_project_id, neon_project_id FROM projects WHERE user_id = $1 ORDER BY id', [userId]);
    return r.rows.map((x) => ({ repoOwner: x.repo_owner, repoName: x.repo_name, vercelProjectId: x.vercel_project_id, neonProjectId: x.neon_project_id }));
  },
  async deleteRows(userId) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      // Tables whose user_id has no cascade, then the projects (cascading to their tasks), then the user (cascading the rest).
      for (const t of ['task_rounds', 'task_events', 'schema_waits', 'activity', 'deploy_codes']) await c.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
      await c.query('DELETE FROM projects WHERE user_id = $1', [userId]);
      await c.query('DELETE FROM tasks WHERE user_id = $1', [userId]);
      await c.query('UPDATE orgs SET created_by = NULL WHERE created_by = $1', [userId]);
      await c.query('UPDATE users SET default_org_id = NULL WHERE id = $1', [userId]);
      await c.query('DELETE FROM users WHERE id = $1', [userId]); // provider_connections, installations, usage, settings, oauth_*, notify_channels, memberships cascade; audit_log keeps its rows with user_id NULL
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  },
};

export const deleteDeps: DeleteDeps = { del: pgDeleteStore, account: pgAccountStore, providerRevoke, hash: (githubId) => sign(`tombstone:${githubId}`) };

export const DELETE_JOB = 'account.delete';
export const enqueueDeletion = (userId: number): Promise<void> => pgJobStore.enqueue({ kind: DELETE_JOB, payload: { userId }, runAt: Date.now(), dedupeKey: `${DELETE_JOB}:${userId}` });
