import { pool } from './db.js';
import { config } from './config.js';
import * as github from './github.js';
import { listConnections, accessTokenFor } from './repos/connections.js';
import { stagingDomain } from './environments.js';
import { NeonApi } from './neonapi.js';
import { VercelApi } from './vercelapi.js';
import { ApiError } from './spikehttp.js';
import { runDoctor, type DoctorPorts, type Check } from './doctor.js';
import { SINGLE_USER_ID } from './scope.js';

// The real ports behind `doctor`. Read-only against GitHub, Vercel and Neon; the one write is the ntfy test push.

const split = (repo: string) => { const [owner, name] = repo.split('/') as [string, string]; return { owner, name }; };
const asStatus = (e: unknown) => (e instanceof ApiError && e.status !== undefined ? { status: e.status } : null);

async function latest(provider: 'vercel' | 'neon') {
  const c = (await listConnections(SINGLE_USER_ID)).find((x) => x.provider === provider && x.status === 'active');
  if (!c) return null;
  const token = await accessTokenFor(SINGLE_USER_ID, c.id);
  return token ? { token, teamId: c.externalId ?? undefined } : null;
}

export const livePorts: DoctorPorts = {
  pingDb: async () => { await pool.query('SELECT 1'); },
  ownerCount: async () => Number((await pool.query<{ n: string }>('SELECT count(*) AS n FROM users')).rows[0]?.n ?? 0),
  githubUser: () => github.whoamiToken(),
  githubRepoAccess: (repo) => github.repoAccess(split(repo)),
  githubBranch: async (repo, branch) => {
    const r = split(repo);
    const exists = await github.branchExists(r, branch);
    return { exists, protected: exists && (await github.branchIsProtected(r, branch)) };
  },
  vercelWhoami: async () => {
    const c = await latest('vercel');
    if (!c) return null;
    try { return await new VercelApi(c.token).whoami(); } catch (e) { const s = asStatus(e); if (s) return s; throw e; }
  },
  vercelProject: async (p) => {
    const c = await latest('vercel');
    if (!c || !p.vercelProjectId) return null;
    const api = new VercelApi(c.token);
    try {
      const proj = await api.getProject(p.vercelProjectId);
      return { productionBranch: proj.productionBranch, domains: await api.listDomains(p.vercelProjectId), envs: await api.listEnv(p.vercelProjectId) };
    } catch (e) { const s = asStatus(e); if (s) return s; throw e; }
  },
  neonWhoami: async () => {
    const c = await latest('neon');
    if (!c) return null;
    try { return await new NeonApi(c.token).whoami(); } catch (e) { const s = asStatus(e); if (s) return s; throw e; }
  },
  // Plain POST, not a task notification: doctor's test is not one of the notification classes.
  ntfyTest: async () => {
    if (!config.ntfyTopic) throw new Error('ntfy is not configured');
    const res = await fetch(`${config.ntfyServer}/${encodeURIComponent(config.ntfyTopic)}`, {
      method: 'POST',
      headers: { ...(config.ntfyToken ? { Authorization: `Bearer ${config.ntfyToken}` } : {}), Title: 'OpenPocket doctor: test' },
      body: 'Notifications are working.',
    });
    if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
  },
  projects: async () => (await pool.query<{ name: string; repo_owner: string; repo_name: string; vercel_project_id: string | null; vercel_connection_id: string | null }>(
    `SELECT name, repo_owner, repo_name, vercel_project_id, vercel_connection_id FROM projects WHERE enabled ORDER BY id`)).rows
    .map((r) => ({ name: r.name, repo: `${r.repo_owner}/${r.repo_name}`, vercelProjectId: r.vercel_project_id, vercelConnectionId: r.vercel_connection_id ? Number(r.vercel_connection_id) : null })),
};

export const runLiveDoctor = (): Promise<Check[]> =>
  runDoctor(livePorts, { mode: config.mode, env: process.env, ntfyConfigured: Boolean(config.ntfyTopic), stagingDomain });
