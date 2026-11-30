import { callJson, type FetchLike } from './spikehttp.js';

export interface VercelEnv { id: string; key: string; type?: string; target?: string[]; gitBranch?: string }

/** Per-git-branch env vars through the Vercel API, with a pasted token (T24 spike). */
export class VercelClient {
  constructor(private token: string, private f: FetchLike = fetch as unknown as FetchLike, private teamId?: string, private base = 'https://api.vercel.com') {}

  private url(path: string, q: Record<string, string> = {}) {
    const p = new URLSearchParams(q);
    if (this.teamId) p.set('teamId', this.teamId);
    const s = p.toString();
    return `${this.base}${path}${s ? `?${s}` : ''}`;
  }

  /** Sets (upserts) a Preview env var scoped to one git branch. */
  async setBranchEnv(projectId: string, gitBranch: string, key: string, value: string): Promise<VercelEnv> {
    const r = await callJson<{ created: VercelEnv }>('Vercel', this.f, this.token, 'POST',
      this.url(`/v10/projects/${encodeURIComponent(projectId)}/env`, { upsert: 'true' }),
      { key, value, type: 'encrypted', target: ['preview'], gitBranch });
    return r.created;
  }

  async listBranchEnvs(projectId: string, gitBranch: string): Promise<VercelEnv[]> {
    const r = await callJson<{ envs: VercelEnv[] }>('Vercel', this.f, this.token, 'GET',
      this.url(`/v9/projects/${encodeURIComponent(projectId)}/env`, { gitBranch }));
    return r.envs.filter(e => e.gitBranch === gitBranch);
  }

  async deleteEnv(projectId: string, envId: string): Promise<void> {
    await callJson('Vercel', this.f, this.token, 'DELETE',
      this.url(`/v9/projects/${encodeURIComponent(projectId)}/env/${encodeURIComponent(envId)}`));
  }

  /** Cleanup when a PR closes: removes every env var scoped to that branch. Returns how many. */
  async cleanupBranch(projectId: string, gitBranch: string): Promise<number> {
    const envs = await this.listBranchEnvs(projectId, gitBranch);
    for (const e of envs) await this.deleteEnv(projectId, e.id);
    return envs.length;
  }
}
