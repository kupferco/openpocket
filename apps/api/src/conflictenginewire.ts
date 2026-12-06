// The conflict engine wired to features (OP #757): loads the files of every open feature of a single project and what main
// changed, then asks conflictengine.ts. Every read takes the project; there is no function without it (per project only).
import { featureRef } from './taskrules.js';
import { featureVerdicts, type FeatureFiles, type FeatureVerdict } from './conflictengine.js';
import { listReleases, listReleaseTasks, type Release } from './repos/releases.js';
import { trackedFiles } from './repos/taskfiles.js';
import { getProject } from './repos/projects.js';
import * as github from './github.js';

export interface VerdictDeps {
  /** Paths `base` changed since `branch` split off; null when GitHub cannot say. */
  changedOnBase(repo: { owner: string; name: string }, base: string, branch: string): Promise<string[] | null>;
}
const real: VerdictDeps = { changedOnBase: github.changedOnBase };

/** The files of a feature: the union of the files of its tasks that are in it (merged) or still waiting to be approved. */
export async function filesOfFeature(r: Release): Promise<string[]> {
  const rts = (await listReleaseTasks(r.id)).filter((x) => x.state === 'in_feature' || x.state === 'waiting');
  const by = await trackedFiles(rts.map((x) => x.taskId));
  return [...new Set([...by.values()].flat())];
}

/** One verdict per open feature of the project (a feature that is live or closed has none). */
export async function projectFeatureVerdicts(projectId: number, deps: VerdictDeps = real): Promise<{ releases: Release[]; verdicts: Map<number, FeatureVerdict> }> {
  const project = await getProject(projectId);
  if (!project) return { releases: [], verdicts: new Map() };
  const releases = (await listReleases(projectId)).filter((r) => r.state === 'open' || r.state === 'going_out');
  const features: FeatureFiles[] = [];
  const mainChanged = new Map<number, string[] | null>();
  for (const r of releases) {
    features.push({ id: r.id, ref: featureRef(project.code, r.number), state: r.state, files: await filesOfFeature(r) });
    if (r.state === 'open') mainChanged.set(r.id, await deps.changedOnBase({ owner: project.repoOwner, name: project.repoName }, r.targetBranch ?? project.defaultBranch, r.branch).catch(() => null));
  }
  return { releases, verdicts: featureVerdicts(features, mainChanged) };
}
