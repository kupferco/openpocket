import { pool } from './db.js';
import { COPILOT_DOCS, CopilotApi } from './copilot.js';
import { githubApp } from './idp.js';
import { userToken } from './githubsignin.js';
import { pgAppStore } from './githubappstore.js';
import { removeProjectKey, type ApiKeyDeps, type ApiKeyStore, type KeyProject } from './apikey.js';
import { setActionsChecks, setupBuildChecks } from './copilotchecks.js';
import type { EngineDeps } from './routes/engine.js';

const projectsOf = async (userId: number): Promise<KeyProject[]> => {
  const r = await pool.query<{ id: string; repo_owner: string; repo_name: string; default_branch: string; installation_id: string }>(
    'SELECT id, repo_owner, repo_name, default_branch, installation_id FROM projects WHERE user_id = $1 AND installation_id IS NOT NULL ORDER BY id', [userId]);
  return r.rows.map((x) => ({ id: Number(x.id), owner: x.repo_owner, name: x.repo_name, defaultBranch: x.default_branch, installationId: Number(x.installation_id) }));
};

export const pgKeyStore: ApiKeyStore = {
  projects: projectsOf,
  async setEngine(projectId, engine) { await pool.query('UPDATE projects SET engine = $2 WHERE id = $1', [projectId, engine]); },
  async setDefaultEngine(userId, engine) { await pool.query('UPDATE users SET engine_default = $2 WHERE id = $1', [userId, engine]); },
  // A new hosted user has no user_settings row yet, so this is an upsert (an UPDATE alone stored nothing).
  async setLast4(userId, last4) { await pool.query('INSERT INTO user_settings (user_id, api_key_last4) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET api_key_last4 = EXCLUDED.api_key_last4, updated_at = now()', [userId, last4]); },
  async audit(userId, action, detail) { await pool.query('INSERT INTO audit_log (user_id, actor, action, detail) VALUES ($1, $2, $3, $4)', [userId, 'user', action, detail]); },
};

export function keyDeps(): ApiKeyDeps | null {
  const app = githubApp();
  return app ? { app, store: pgKeyStore, http: app.http } : null;
}

export function engineDeps(): EngineDeps | null {
  const keys = keyDeps();
  const app = githubApp();
  if (!keys || !app) return null;
  return {
    keys,
    copilotDocs: COPILOT_DOCS,
    async last4(userId) { return (await pool.query<{ api_key_last4: string | null }>('SELECT api_key_last4 FROM user_settings WHERE user_id = $1', [userId])).rows[0]?.api_key_last4 ?? null; },
    async userEngine(userId) { return (await pool.query<{ engine_default: string | null }>('SELECT engine_default FROM users WHERE id = $1', [userId])).rows[0]?.engine_default ?? null; },
    async setUserEngine(userId, engine) { await pgKeyStore.setDefaultEngine(userId, engine); },
    async copilotSetup(userId) {
      const out: { name: string; prUrl: string | null; note: string }[] = [];
      for (const p of await projectsOf(userId)) {
        const repo = { fullName: `${p.owner}/${p.name}`, owner: p.owner, name: p.name, defaultBranch: p.defaultBranch, private: true };
        try {
          out.push({ name: repo.fullName, ...(await setupBuildChecks(app, await app.installationToken(p.installationId), repo)) });
        } catch (err) {
          out.push({ name: repo.fullName, prUrl: null, note: err instanceof Error && err.name === 'GithubAppError' ? err.message : 'Could not set up the checks.' });
        }
      }
      return out;
    },
    async actionsChecks(userId) {
      return (await pool.query<{ on: boolean }>('SELECT bool_or(copilot_actions_checks) AS on FROM projects WHERE user_id = $1', [userId])).rows[0]?.on ?? false;
    },
    async setActionsChecks(userId, on) {
      const out: { name: string; prUrl: string | null }[] = [];
      for (const p of await projectsOf(userId)) {
        const repo = { fullName: `${p.owner}/${p.name}`, owner: p.owner, name: p.name, defaultBranch: p.defaultBranch, private: true };
        out.push({ name: repo.fullName, prUrl: await setActionsChecks(app, await app.installationToken(p.installationId), repo, on) });
        await pool.query('UPDATE projects SET copilot_actions_checks = $2 WHERE id = $1', [p.id, on]);
      }
      return out;
    },
    async copilotDetected(userId) {
      const p = (await projectsOf(userId))[0];
      if (!p) return null;
      try {
        const found = await new CopilotApi(app.http).findCopilot(await userToken(app, pgAppStore, userId), p.owner, p.name);
        return { repo: `${p.owner}/${p.name}`, assignable: found !== null };
      } catch {
        return { repo: `${p.owner}/${p.name}`, assignable: false };
      }
    },
  };
}

// A removed project loses its ANTHROPIC_API_KEY secret (best effort).
export async function dropProjectKey(projectId: number): Promise<void> {
  const keys = keyDeps();
  if (!keys) return;
  const r = await pool.query<{ id: string; user_id: string; repo_owner: string; repo_name: string; default_branch: string; installation_id: string | null }>(
    'SELECT id, user_id, repo_owner, repo_name, default_branch, installation_id FROM projects WHERE id = $1', [projectId]);
  const p = r.rows[0];
  if (!p?.installation_id) return;
  await removeProjectKey(keys, { id: Number(p.id), owner: p.repo_owner, name: p.repo_name, defaultBranch: p.default_branch, installationId: Number(p.installation_id) }).catch((err) => console.error('project key cleanup failed', err instanceof Error ? err.name : 'error'));
}
