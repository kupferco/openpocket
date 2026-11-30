import { ApiError, callJson, type FetchLike } from './spikehttp.js';
import { SEED_BRANCH, type NeonBranch } from './neonspike.js';

// Neon API for "Connect Neon" (OP T27), with a pasted API key (OAuth arrives in T53).
// Errors carry the status only (spikehttp), so the key never reaches a log.

export const PRODUCTION_DB_BRANCH = 'main';
export const STAGING_BRANCH = 'staging';
export { SEED_BRANCH };

export interface NeonProject { id: string; name: string; database: string; role: string; mainBranchId: string; mainUri: string }

export class NeonApi {
  constructor(private key: string, private f: FetchLike = fetch as unknown as FetchLike, private base = 'https://console.neon.tech/api/v2') {}
  private call<T>(method: string, path: string, body?: unknown) {
    return callJson<T>('Neon', this.f, this.key, method, `${this.base}${path}`, body);
  }

  /** Checks the pasted key; returns the account it belongs to. */
  async whoami(): Promise<{ id: string; name: string }> {
    const r = await this.call<{ id?: string; login?: string; email?: string }>('GET', '/users/me');
    return { id: r.id ?? '', name: r.login ?? r.email ?? '' };
  }

  /** A new project whose default branch is `main`: the production data, empty at this point. */
  async createProject(name: string): Promise<NeonProject> {
    const r = await this.call<{
      project: { id: string; name: string };
      branch: { id: string };
      databases: Array<{ name: string }>;
      roles: Array<{ name: string }>;
      connection_uris?: Array<{ connection_uri: string }>;
    }>('POST', '/projects', { project: { name, branch: { name: PRODUCTION_DB_BRANCH } } });
    return {
      id: r.project.id, name: r.project.name, mainBranchId: r.branch.id,
      database: r.databases[0]?.name ?? 'neondb', role: r.roles[0]?.name ?? 'neondb_owner',
      mainUri: r.connection_uris?.[0]?.connection_uri ?? '',
    };
  }

  async listBranches(projectId: string): Promise<NeonBranch[]> {
    return (await this.call<{ branches: NeonBranch[] }>('GET', `/projects/${projectId}/branches`)).branches;
  }

  async createBranch(projectId: string, name: string, parentId: string): Promise<NeonBranch> {
    const r = await this.call<{ branch: NeonBranch }>('POST', `/projects/${projectId}/branches`, { branch: { name, parent_id: parentId }, endpoints: [{ type: 'read_write' }] });
    return r.branch;
  }

  async connectionUri(projectId: string, branchId: string, database: string, role: string): Promise<string> {
    const q = new URLSearchParams({ branch_id: branchId, database_name: database, role_name: role, pooled: 'true' });
    return (await this.call<{ uri: string }>('GET', `/projects/${projectId}/connection_uri?${q}`)).uri;
  }

  /** Deletes a branch. Refuses the production branch; a branch that is already gone counts as deleted. */
  async deleteBranch(projectId: string, branch: { id: string; primary?: boolean }): Promise<void> {
    if (branch.primary) throw new Error('refusing to delete the production branch');
    try {
      await this.call('DELETE', `/projects/${projectId}/branches/${branch.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return;
      throw err;
    }
  }
}
