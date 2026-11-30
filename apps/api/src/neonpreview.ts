import { previewBranchName } from './neonspike.js';
import { SEED_BRANCH, STAGING_BRANCH } from './neonapi.js';

// Neon branch per preview (OP T28, plan 5.3). On PR open: branch `preview/pr-<n>` from `preview-seed`, its
// DATABASE_URL set in the Preview scope for that git branch only. On PR close: both deleted. A
// reconciliation pass deletes branches whose PR is no longer open. "Reset staging data" recreates the
// `staging` branch from the seed, on request only.
//
// Production data never reaches a preview: the only parent used is `preview-seed`, it is refused when
// that is the primary branch, and the production connection string is never an input here. Ports are
// injected (one Neon project, one Vercel project), so this runs without a network.

export interface NeonBranchLite { id: string; name: string; parent_id?: string; primary?: boolean }

export interface PreviewPorts {
  listBranches(): Promise<NeonBranchLite[]>;
  createBranch(name: string, parentId: string): Promise<NeonBranchLite>;
  deleteBranch(b: NeonBranchLite): Promise<void>;
  /** Connection string of a (non-production) branch. */
  connectionUri(branchId: string): Promise<string>;
  /** Preview-scope DATABASE_URL for one git branch. */
  setBranchUrl(gitBranch: string, uri: string): Promise<void>;
  deleteBranchUrl(gitBranch: string): Promise<void>;
  /** Staging is `main` as a Preview, so its variable is scoped to the git branch `main`. */
  setStagingUrl(uri: string): Promise<void>;
  /** Remembers the Neon branch on the task (`tasks.neon_branch`); null clears it. */
  recordBranch(taskId: number, name: string | null): Promise<void>;
}

const PREVIEW_NAME = /^preview\/pr-(\d+)$/;
export const prFromBranchName = (name: string): number | null => {
  const m = PREVIEW_NAME.exec(name);
  return m ? Number(m[1]) : null;
};

export type CreateResult = { kind: 'created' | 'exists'; branch: string; uri: string };

export async function createPreviewDb(p: PreviewPorts, i: { pr: number; gitBranch: string; taskId?: number | null }): Promise<CreateResult> {
  const name = previewBranchName(i.pr);
  const all = await p.listBranches();
  const seed = all.find((b) => b.name === SEED_BRANCH);
  if (!seed) throw new Error(`The Neon project has no ${SEED_BRANCH} branch, so there is no fake data to build a preview database from.`);
  if (seed.primary) throw new Error(`${SEED_BRANCH} is the production branch; a preview is never made from production data.`);
  let b = all.find((x) => x.name === name);
  let kind: CreateResult['kind'] = 'exists';
  if (b && b.parent_id !== seed.id) {
    // Whatever it was forked from, it is not the seed: remove it rather than point a preview at it.
    if (!b.primary) await p.deleteBranch(b);
    throw new Error(`${name} was not made from ${SEED_BRANCH}, so it was deleted and not used. Try again.`);
  }
  if (!b) { b = await p.createBranch(name, seed.id); kind = 'created'; }
  // Re-setting the variable on a repeat is how a half-finished earlier run is repaired.
  const uri = await p.connectionUri(b.id);
  await p.setBranchUrl(i.gitBranch, uri);
  if (i.taskId) await p.recordBranch(i.taskId, name);
  return { kind, branch: name, uri };
}

export async function deletePreviewDb(p: PreviewPorts, i: { pr: number; gitBranch: string; taskId?: number | null }): Promise<{ deleted: boolean }> {
  const name = previewBranchName(i.pr);
  // The variable goes first: a preview must never keep a URL to a branch that is gone.
  await p.deleteBranchUrl(i.gitBranch);
  const b = (await p.listBranches()).find((x) => x.name === name);
  if (b) await p.deleteBranch(b); // deleteBranch refuses a primary branch
  if (i.taskId) await p.recordBranch(i.taskId, null);
  return { deleted: !!b };
}

/** Deletes `preview/pr-<n>` branches whose PR is not open. Only names of that shape are ever touched. */
export async function reconcileOrphans(p: PreviewPorts, openPrs: ReadonlySet<number>, gitBranchOf: (pr: number) => Promise<string | null>): Promise<number[]> {
  const gone: number[] = [];
  for (const b of await p.listBranches()) {
    const pr = prFromBranchName(b.name);
    if (pr === null || b.primary || openPrs.has(pr)) continue;
    const git = await gitBranchOf(pr);
    if (git) await p.deleteBranchUrl(git);
    await p.deleteBranch(b);
    gone.push(pr);
  }
  return gone;
}

/** "Reset staging data on request": `staging` is recreated from the seed. Nothing else is touched. */
export async function recreateStaging(p: PreviewPorts, i: { requested: boolean }): Promise<{ ok: boolean; note: string }> {
  if (!i.requested) return { ok: false, note: 'Staging data is only reset when you ask for it. Nothing was changed.' };
  const all = await p.listBranches();
  const seed = all.find((b) => b.name === SEED_BRANCH);
  if (!seed || seed.primary) return { ok: false, note: `There is no safe ${SEED_BRANCH} branch to rebuild staging from. Nothing was changed.` };
  const old = all.find((b) => b.name === STAGING_BRANCH);
  if (old?.primary) return { ok: false, note: 'The staging branch is the production branch, so I did not touch it.' };
  if (old) await p.deleteBranch(old);
  const fresh = await p.createBranch(STAGING_BRANCH, seed.id);
  await p.setStagingUrl(await p.connectionUri(fresh.id));
  return { ok: true, note: 'Staging data is reset to the fake seed data. Production was not touched.' };
}
