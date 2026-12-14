import { pool } from './db.js';
import { createProject, findProjectByRepo, listProjects } from './repos/projects.js';
import { markLatest, readLatestTokens, upsertConnection } from './repos/connections.js';
import { ensureOrg, orgRole } from './repos/orgs.js';
import { pgAccountStore } from './accountstore.js';
import { reconnected } from './account.js';
import { enforceProject } from './userlimitsdb.js';
import type { AppStore } from './githubsignin.js';
import { config } from './config.js';
import { claimOwner } from './conversionstore.js';

const titleCase = (s: string) => s.split(/[-_\s]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');
const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';

export const pgAppStore: AppStore = {
  async userExists(u) {
    const { rows } = await pool.query(`SELECT 1 FROM users WHERE github_id = $1 LIMIT 1`, [u.id]);
    if (rows.length) return true;
    // The converted instance's owner takes user 1 on the first sign-in: that is not a new account.
    return !!(config.mode === 'multi' && config.ownerGithubLogin && u.login.toLowerCase() === config.ownerGithubLogin.toLowerCase());
  },
  async upsertUser(u) {
    // A converted single instance: the owner's first sign-in takes user 1 and all its data (conversion.ts). Everyone else is a new user.
    if (config.mode === 'multi' && config.ownerGithubLogin) {
      const client = await pool.connect();
      try {
        await claimOwner(client, { gh: u, ownerLogin: config.ownerGithubLogin, ownerId: config.ownerGithubId });
      } finally {
        client.release();
      }
    }
    const { rows } = await pool.query<{ id: string; status: string }>(
      `INSERT INTO users (github_id, login, name, avatar_url, email, last_seen_at) VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (github_id) DO UPDATE SET login = EXCLUDED.login, name = EXCLUDED.name, avatar_url = EXCLUDED.avatar_url,
         email = COALESCE(EXCLUDED.email, users.email), last_seen_at = now()
       RETURNING id, status`,
      [u.id, u.login, u.name, u.avatarUrl, u.email],
    );
    return { userId: Number(rows[0]!.id), active: rows[0]!.status === 'active' };
  },
  async saveConnection(userId, t, githubId) {
    await upsertConnection(userId, 'github', { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt, externalId: String(githubId) });
  },
  async loadConnection(userId) {
    const t = await readLatestTokens(userId, 'github');
    return t?.accessToken ? { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt } : null;
  },
  async markConnection(userId, status) {
    await markLatest(userId, 'github', status);
  },
  async saveInstallation(userId, i) {
    await pool.query(
      `INSERT INTO github_installations (installation_id, user_id, org_id, account_login, repository_selection, suspended_at)
       VALUES ($1,$2,$6,$3,$4, CASE WHEN $5 THEN now() END)
       ON CONFLICT (installation_id) DO UPDATE SET account_login = EXCLUDED.account_login, repository_selection = EXCLUDED.repository_selection,
         suspended_at = EXCLUDED.suspended_at
       WHERE github_installations.user_id = $2`,
      [i.installationId, userId, i.accountLogin, i.repositorySelection, i.suspended, await ensureOrg(userId)],
    );
  },
  async createProject(userId, repo, installationId) {
    const existing = await findProjectByRepo(repo.owner, repo.name, userId);
    if (existing) return { id: existing.id, created: false };
    await enforceProject(userId);
    const taken = new Set((await listProjects(userId)).map((p) => p.slug));
    let slug = slugOf(repo.name);
    if (taken.has(slug)) slug = slugOf(`${repo.owner}-${repo.name}`);
    const p = await createProject({
      repoOwner: repo.owner, repoName: repo.name, name: titleCase(repo.name), slug, defaultBranch: repo.defaultBranch, stagingUrl: null,
    }, userId);
    await pool.query('UPDATE projects SET installation_id = $2, org_id = $3 WHERE id = $1', [p.id, installationId, await ensureOrg(userId)]);
    return { id: p.id, created: true };
  },
  async projectCount(userId) {
    return (await listProjects(userId)).length;
  },
  async reconnected(userId) {
    await reconnected(pgAccountStore, userId, 'github');
  },
  async orgRole(userId) {
    return orgRole(await ensureOrg(userId), userId);
  },
  async audit(userId, action, detail) {
    await pool.query(`INSERT INTO audit_log (user_id, actor, action, detail) VALUES ($1, 'user', $2, $3)`, [userId, action, detail]);
  },
};
