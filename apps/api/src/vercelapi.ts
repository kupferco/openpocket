import { ApiError, callJson, type FetchLike } from './spikehttp.js';

// Vercel API for "Connect Vercel" (OP T25), with a pasted token (OAuth arrives in T53).
// Errors carry the status only (spikehttp), so the token never reaches a log.

export type DeploymentState = 'QUEUED' | 'INITIALIZING' | 'BUILDING' | 'READY' | 'ERROR' | 'CANCELED';
export interface VercelDeployment { id: string; url: string; state: DeploymentState; sha: string | null; createdAt: number }
export interface VercelEnvVar { id: string; key: string; target: string[]; gitBranch: string | null }
export interface VercelProject { id: string; name: string }

export interface DomainStatus {
  verified: boolean; misconfigured: boolean;
  verification: Array<{ type: string; name: string; value: string }>;
  cname: string | null; ipv4: string | null;
}

export const PRODUCTION_BRANCH = 'production';

export class VercelApi {
  constructor(private token: string, private teamId?: string, private f: FetchLike = fetch as unknown as FetchLike, private base = 'https://api.vercel.com') {}

  private url(path: string, q: Record<string, string> = {}) {
    const p = new URLSearchParams(q);
    if (this.teamId) p.set('teamId', this.teamId);
    const s = p.toString();
    return `${this.base}${path}${s ? `?${s}` : ''}`;
  }
  private call<T>(method: string, path: string, q?: Record<string, string>, body?: unknown) {
    return callJson<T>('Vercel', this.f, this.token, method, this.url(path, q), body);
  }

  /** Checks the pasted token; returns the account it belongs to. */
  async whoami(): Promise<{ id: string; name: string }> {
    const r = await this.call<{ user: { id?: string; uid?: string; username?: string; name?: string } }>('GET', '/v2/user');
    return { id: r.user.id ?? r.user.uid ?? '', name: r.user.username ?? r.user.name ?? '' };
  }

  /** Creates the project linked to a GitHub repo, production branch `production`. */
  async createProject(name: string, repo: string): Promise<VercelProject> {
    const p = await this.call<{ id: string; name: string }>('POST', '/v11/projects', {}, { name, gitRepository: { type: 'github', repo } });
    await this.call('PATCH', `/v9/projects/${encodeURIComponent(p.id)}`, {}, { productionBranch: PRODUCTION_BRANCH });
    return { id: p.id, name: p.name };
  }

  async setEnv(projectId: string, vars: Record<string, string>, target: Array<'production' | 'preview' | 'development'> = ['production', 'preview']): Promise<number> {
    let n = 0;
    for (const [key, value] of Object.entries(vars)) {
      await this.call('POST', `/v10/projects/${encodeURIComponent(projectId)}/env`, { upsert: 'true' }, { key, value, type: 'encrypted', target });
      n++;
    }
    return n;
  }

  /**
   * One env var in one scope. `gitBranch` scopes a Preview var to one branch (T24: it wins over the
   * all-branches Preview value); Vercel refuses it for the production branch.
   */
  async setScopedEnv(projectId: string, key: string, value: string, target: 'production' | 'preview', gitBranch?: string): Promise<void> {
    await this.call('POST', `/v10/projects/${encodeURIComponent(projectId)}/env`, { upsert: 'true' },
      { key, value, type: 'encrypted', target: [target], ...(gitBranch ? { gitBranch } : {}) });
  }

  /** The newest deployment for a commit, or undefined while Vercel has not seen it. */
  async deploymentForSha(projectId: string, sha: string): Promise<VercelDeployment | undefined> {
    const r = await this.call<{ deployments: Array<{ uid: string; url: string; state?: string; readyState?: string; created?: number; createdAt?: number; meta?: Record<string, string> }> }>(
      'GET', '/v6/deployments', { projectId, 'meta-githubCommitSha': sha, limit: '5' });
    const list = (r.deployments ?? []).filter((d) => !d.meta?.githubCommitSha || d.meta.githubCommitSha === sha);
    const d = list.sort((a, b) => (b.created ?? b.createdAt ?? 0) - (a.created ?? a.createdAt ?? 0))[0];
    if (!d) return undefined;
    return { id: d.uid, url: d.url.startsWith('http') ? d.url : `https://${d.url}`, state: (d.readyState ?? d.state ?? 'QUEUED') as DeploymentState, sha, createdAt: d.created ?? d.createdAt ?? 0 };
  }

  // --- Environments (OP T26) ---------------------------------------------------------------

  async getProject(projectId: string): Promise<{ id: string; name: string; productionBranch: string | null }> {
    const p = await this.call<{ id: string; name: string; link?: { productionBranch?: string } ; productionBranch?: string }>('GET', `/v9/projects/${encodeURIComponent(projectId)}`);
    return { id: p.id, name: p.name, productionBranch: p.link?.productionBranch ?? p.productionBranch ?? null };
  }

  async setProductionBranch(projectId: string, branch: string): Promise<void> {
    await this.call('PATCH', `/v9/projects/${encodeURIComponent(projectId)}`, {}, { productionBranch: branch });
  }

  async listEnv(projectId: string): Promise<VercelEnvVar[]> {
    const r = await this.call<{ envs?: Array<{ id: string; key: string; target?: string[] | string; gitBranch?: string | null }> }>('GET', `/v9/projects/${encodeURIComponent(projectId)}/env`);
    return (r.envs ?? []).map((e) => ({ id: e.id, key: e.key, target: Array.isArray(e.target) ? e.target : e.target ? [e.target] : [], gitBranch: e.gitBranch ?? null }));
  }

  /** A variable in Preview scope for one git branch only (`upsert`, so a repeat is safe). */
  async setBranchEnv(projectId: string, gitBranch: string, vars: Record<string, string>): Promise<number> {
    let n = 0;
    for (const [key, value] of Object.entries(vars)) {
      await this.call('POST', `/v10/projects/${encodeURIComponent(projectId)}/env`, { upsert: 'true' }, { key, value, type: 'encrypted', target: ['preview'], gitBranch });
      n++;
    }
    return n;
  }

  /** Deployment protection (OP #799): sets the project's "Protection Bypass for Automation" secret, so the preview Worker can open protected previews. */
  async setProtectionBypass(projectId: string, secret: string): Promise<void> {
    await this.call('PATCH', `/v1/projects/${encodeURIComponent(projectId)}/protection-bypass`, {}, { revoke: false, generate: { secret } });
  }

  /** Removes a Preview variable scoped to one git branch (and only that one). Already gone is fine. */
  async deleteBranchEnv(projectId: string, key: string, gitBranch: string): Promise<number> {
    const hits = (await this.listEnv(projectId)).filter((e) => e.key === key && e.gitBranch === gitBranch && e.target.includes('preview'));
    for (const e of hits) {
      try { await this.call('DELETE', `/v9/projects/${encodeURIComponent(projectId)}/env/${encodeURIComponent(e.id)}`); }
      catch (err) { if (!(err instanceof ApiError && err.status === 404)) throw err; }
    }
    return hits.length;
  }

  async listDomains(projectId: string): Promise<Array<{ name: string; gitBranch: string | null }>> {
    const r = await this.call<{ domains?: Array<{ name: string; gitBranch?: string | null }> }>('GET', `/v9/projects/${encodeURIComponent(projectId)}/domains`);
    return (r.domains ?? []).map((d) => ({ name: d.name, gitBranch: d.gitBranch ?? null }));
  }

  /** Assigns a domain to a git branch (the staging domain follows `main`). */
  async addBranchDomain(projectId: string, name: string, gitBranch: string): Promise<void> {
    await this.call('POST', `/v10/projects/${encodeURIComponent(projectId)}/domains`, {}, { name, gitBranch });
  }

  // --- Custom domain (OP T34) ---------------------------------------------------------------
  // OpenPocket never touches the user's DNS: it only adds the domain to the project and reads
  // what Vercel says the owner has to set.

  /** Adds a domain to the project (production unless a git branch is given). Adding twice is fine. */
  async addProjectDomain(projectId: string, name: string, gitBranch?: string): Promise<void> {
    try {
      await this.call('POST', `/v10/projects/${encodeURIComponent(projectId)}/domains`, {}, gitBranch ? { name, gitBranch } : { name });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) return; // already on this project
      throw err;
    }
  }

  async removeProjectDomain(projectId: string, name: string): Promise<void> {
    try {
      await this.call('DELETE', `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(name)}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return; // already gone
      throw err;
    }
  }

  /** Verification state of a domain on the project and the DNS records Vercel wants. */
  async domainStatus(projectId: string, name: string): Promise<DomainStatus> {
    const d = await this.call<{ verified?: boolean; verification?: Array<{ type: string; domain: string; value: string }> }>(
      'GET', `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(name)}`);
    const cfg = await this.call<{ misconfigured?: boolean; recommendedCNAME?: Array<{ rank: number; value: string }>; recommendedIPv4?: Array<{ rank: number; value: string[] }> }>(
      'GET', `/v6/domains/${encodeURIComponent(name)}/config`, { projectIdOrName: projectId });
    const best = <T extends { rank: number }>(l?: T[]) => [...(l ?? [])].sort((a, b) => a.rank - b.rank)[0];
    return {
      verified: d.verified !== false,
      misconfigured: cfg.misconfigured === true,
      verification: (d.verification ?? []).map((v) => ({ type: v.type, name: v.domain, value: v.value })),
      cname: best(cfg.recommendedCNAME)?.value ?? null,
      ipv4: best(cfg.recommendedIPv4)?.value?.[0] ?? null,
    };
  }
}
