import { pool } from './db.js';
import { config } from './config.js';
import { notify } from './notify.js';
import { record } from './eventwire.js';
import { refresh } from './service.js';
import { queuePreviewDb } from './neonpreviewwire.js';
import { pokeJobs } from './jobstore.js';
import { markLatest } from './repos/connections.js';
import { ensureOrg } from './repos/orgs.js';
import { writeAudit } from './repos/audit.js';
import { pgAccountStore } from './accountstore.js';
import { syncRepoUntracked } from './untrackedwire.js';
import { onMainMerged } from './projectmemorywire.js';
import { copilotQuota, linkCopilotPr } from './copilotwire.js';
import type { AppHookActions, AppHookStore } from './githubwebhook.js';

// Production wiring of githubwebhook.ts: Postgres store, today's service code as actions.
export const pgHookStore: AppHookStore = {
  async claimDelivery(id) {
    const r = await pool.query(`INSERT INTO webhook_deliveries (delivery_id) VALUES ($1) ON CONFLICT DO NOTHING`, [id]);
    return (r.rowCount ?? 0) > 0;
  },
  async releaseDelivery(id) {
    await pool.query('DELETE FROM webhook_deliveries WHERE delivery_id = $1', [id]);
  },
  async findInstallation(installationId) {
    const r = await pool.query<{ user_id: string; org_id: string | null }>('SELECT user_id, org_id FROM github_installations WHERE installation_id = $1', [installationId]);
    return r.rows[0] ? { installationId, userId: Number(r.rows[0].user_id), orgId: r.rows[0].org_id ? Number(r.rows[0].org_id) : null } : null;
  },
  async userByGithubId(githubId) {
    const r = await pool.query<{ id: string }>(`SELECT id FROM users WHERE github_id = $1 AND status = 'active'`, [githubId]);
    return r.rows[0] ? Number(r.rows[0].id) : null;
  },
  orgOf: ensureOrg,
  async upsertInstallation(i) {
    await pool.query(
      `INSERT INTO github_installations (installation_id, user_id, org_id, account_login, repository_selection, suspended_at)
       VALUES ($1,$2,$3,$4,$5, CASE WHEN $6 THEN now() END)
       ON CONFLICT (installation_id) DO UPDATE SET account_login = EXCLUDED.account_login, repository_selection = EXCLUDED.repository_selection,
         suspended_at = EXCLUDED.suspended_at, org_id = COALESCE(github_installations.org_id, EXCLUDED.org_id)`,
      [i.installationId, i.userId, i.orgId, i.accountLogin, i.repositorySelection, i.suspended],
    );
  },
  async setSuspended(installationId, suspended) {
    await pool.query('UPDATE github_installations SET suspended_at = CASE WHEN $2 THEN now() END WHERE installation_id = $1', [installationId, suspended]);
  },
  async deleteInstallation(installationId) {
    await pool.query('DELETE FROM github_installations WHERE installation_id = $1', [installationId]);
    await pool.query('UPDATE projects SET installation_id = NULL WHERE installation_id = $1', [installationId]);
  },
  async revokeConnection(userId) {
    const was = await pool.query(`SELECT 1 FROM provider_connections WHERE user_id = $1 AND provider = 'github' AND status = 'active'`, [userId]);
    await markLatest(userId, 'github', 'revoked');
    await writeAudit(userId, 'github', 'disconnect', 'github revoked by GitHub');
    await pgAccountStore.hold(userId, 'github');
    return (was.rowCount ?? 0) > 0;
  },
  async projectByRepo(installationId, owner, name) {
    const r = await pool.query<{ id: string; org_id: string | null; user_id: string }>(
      `SELECT id, org_id, user_id FROM projects WHERE installation_id = $1 AND lower(repo_owner) = lower($2) AND lower(repo_name) = lower($3)`,
      [installationId, owner, name],
    );
    return r.rows[0] ? { id: Number(r.rows[0].id), orgId: r.rows[0].org_id ? Number(r.rows[0].org_id) : null, userId: Number(r.rows[0].user_id) } : null;
  },
  async projectByRepoOnly(owner, name) {
    const r = await pool.query<{ id: string; org_id: string | null; user_id: string }>(
      `SELECT id, org_id, user_id FROM projects WHERE lower(repo_owner) = lower($1) AND lower(repo_name) = lower($2) ORDER BY id LIMIT 1`, [owner, name]);
    return r.rows[0] ? { id: Number(r.rows[0].id), orgId: r.rows[0].org_id ? Number(r.rows[0].org_id) : null, userId: Number(r.rows[0].user_id) } : null;
  },
  async taskByIssue(projectId, issueNumber) {
    const r = await pool.query<{ id: string }>(`SELECT id FROM tasks WHERE project_id = $1 AND issue_number = $2 AND engine = 'copilot' ORDER BY id DESC LIMIT 1`, [projectId, issueNumber]);
    return r.rows[0] ? Number(r.rows[0].id) : null;
  },
  async taskByPr(projectId, prNumber) {
    const r = await pool.query<{ id: string }>('SELECT id FROM tasks WHERE project_id = $1 AND pr_number = $2 ORDER BY id DESC LIMIT 1', [projectId, prNumber]);
    return r.rows[0] ? Number(r.rows[0].id) : null;
  },
};

export const hookActions: AppHookActions = {
  linkCopilotPr,
  copilotQuota,
  record: async (ev) => ({ result: (await record(ev)).result }),
  refresh: async (id) => { await refresh(id); },
  accountNotice: (userId, title, body) => notify(title, body, config.publicUrl || undefined, userId),
  previewDb: (action, j) => queuePreviewDb(action, j),
  untracked: syncRepoUntracked,
  mainMerged: onMainMerged,
  poke: pokeJobs,
};
