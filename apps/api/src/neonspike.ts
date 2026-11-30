import { callJson, type FetchLike } from './spikehttp.js';

export interface NeonBranch { id: string; name: string; parent_id?: string; primary?: boolean }

export const SEED_BRANCH = 'preview-seed';
export const previewBranchName = (pr: number) => `preview/pr-${pr}`;

/** Neon branches per PR with a pasted API key (T24 spike). Previews only ever fork preview-seed. */
export class NeonClient {
  constructor(private key: string, private f: FetchLike = fetch as unknown as FetchLike, private base = 'https://console.neon.tech/api/v2') {}

  /** Checks a pasted API key; returns the account it belongs to (T36). A bad key throws ApiError, nothing is stored. */
  async whoami(): Promise<{ id: string; name: string }> {
    const r = await callJson<{ id?: string; login?: string; email?: string; name?: string }>('Neon', this.f, this.key, 'GET', `${this.base}/users/me`);
    return { id: r.id ?? '', name: r.name || r.login || r.email || '' };
  }

  async listBranches(projectId: string): Promise<NeonBranch[]> {
    const r = await callJson<{ branches: NeonBranch[] }>('Neon', this.f, this.key, 'GET', `${this.base}/projects/${projectId}/branches`);
    return r.branches;
  }

  /** Creates `preview/pr-<n>` from `preview-seed`; never from the primary branch (real data). */
  async createPreviewBranch(projectId: string, pr: number): Promise<{ branch: NeonBranch; host?: string }> {
    const seed = (await this.listBranches(projectId)).find(b => b.name === SEED_BRANCH);
    if (!seed) throw new Error(`Neon project has no ${SEED_BRANCH} branch`);
    if (seed.primary) throw new Error(`${SEED_BRANCH} must not be the primary branch`);
    const r = await callJson<{ branch: NeonBranch; endpoints?: { host: string }[] }>('Neon', this.f, this.key, 'POST',
      `${this.base}/projects/${projectId}/branches`,
      { branch: { name: previewBranchName(pr), parent_id: seed.id }, endpoints: [{ type: 'read_write' }] });
    return { branch: r.branch, host: r.endpoints?.[0]?.host };
  }

  async connectionUri(projectId: string, branchId: string, database: string, role: string): Promise<string> {
    const q = new URLSearchParams({ branch_id: branchId, database_name: database, role_name: role, pooled: 'true' });
    const r = await callJson<{ uri: string }>('Neon', this.f, this.key, 'GET', `${this.base}/projects/${projectId}/connection_uri?${q}`);
    return r.uri;
  }

  /** Cleanup on PR close. Returns false when there was nothing to delete. */
  async deletePreviewBranch(projectId: string, pr: number): Promise<boolean> {
    const b = (await this.listBranches(projectId)).find(x => x.name === previewBranchName(pr));
    if (!b) return false;
    if (b.primary) throw new Error('refusing to delete the primary branch');
    await callJson('Neon', this.f, this.key, 'DELETE', `${this.base}/projects/${projectId}/branches/${b.id}`);
    return true;
  }
}
