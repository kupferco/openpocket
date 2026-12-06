// Connects the conflict engine (conflictengine.ts) to the tasks. Every read takes a Scope (org and project of the task's
// own row), never "all projects".
import { listTasks, type Task } from './repos/tasks.js';
import { projectTaskFeatures, scopeOfTask, trackedFiles } from './repos/taskfiles.js';
import { taskVerdict, featureVerdicts, type Scope, type TaskFiles, type Verdict, type FeatureFiles, type FeatureVerdict } from './conflictengine.js';
import { featureRef } from './taskrules.js';
import { listReleases, listReleaseTasks, type Release } from './repos/releases.js';
import { getProject } from './repos/projects.js';
import * as github from './github.js';
import { isActive } from './serial.js';

// What the engine says about a task that is about to start: held by an earlier task of its feature, or free.
// Planning and diagnosis tasks, and tasks that reported nothing, are free.
export async function startVerdict(task: Task, readyIds: Set<number>): Promise<{ verdict: Verdict; scope: Scope } | null> {
  const scope = await scopeOfTask(task.id);
  if (!scope) return null;
  const features = await projectTaskFeatures(scope);
  const featureId = features.get(task.id) ?? null;
  if (featureId == null) return { verdict: { kind: 'free', notReported: [] }, scope };
  const mates = (await listTasks({ projectId: scope.projectId, limit: 500 })).filter((t) => features.get(t.id) === featureId);
  const files = await trackedFiles(mates.map((t) => t.id));
  const view = (t: Task): TaskFiles => ({
    ...scope, id: t.id, featureId, files: files.get(t.id) ?? [],
    active: isActive({ id: t.id, state: t.state, prodState: t.prodState, kind: t.kind, kindAlso: t.kindAlso, exclusive: t.exclusive, archived: t.archiveOverride === 'archived', ready: readyIds.has(t.id) }),
    codeTask: t.taskType === 'change' || t.taskType == null,
  });
  const me = mates.find((t) => t.id === task.id) ?? task;
  return { verdict: taskVerdict(view(me), mates.map(view)), scope };
}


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
