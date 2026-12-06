// Features engine wiring (OP #555): the real dependencies of releaseengine.ts, and the hook the deploy report calls.
// Kept apart from service.ts so the engine has no import of it.
import { announce } from './activity.js';
import { stageAnnouncement } from './staging.js';
import { githubOps, releaseLive, type EngineDeps } from './releaseengine.js';
import { releaseByDeploySha, updateRelease, getRelease } from './repos/releases.js';
import { getProject, type Project } from './repos/projects.js';
import { updateTask } from './repos/tasks.js';
import * as github from './github.js';
import { featureSyncPlan } from './featuresync.js';
import { projectFeatureVerdicts } from './conflictenginewire.js';

const repoOf = (p: Project): github.Repo => ({ owner: p.repoOwner, name: p.repoName });

export async function realDeps(): Promise<EngineDeps> {
  // Loaded when used: service.ts imports this file's siblings, not the other way round.
  const svc = await import('./service.js');
  return {
    git: githubOps,
    // One event to the existing dispatch (announce): the per-person settings there decide whether and how anyone hears about it.
    raiseComment: async (e) => {
      const r = await getRelease(e.releaseId);
      const project = await getProject(e.projectId);
      if (!r || !project) return;
      await announce({
        projectId: project.id, kind: 'info', status: 'New comment on a feature', title: `${project.name}: feature #${r.number} ${r.title}`,
        summary: `Someone commented on feature #${r.number}: ${e.text}`, action: 'Open the feature to read it.', body: e.text,
      }, true);
    },
    // One event per stage to the same dispatch; QA hears about Ready for QA through their own notification settings.
    raiseStage: async (e) => {
      const r = await getRelease(e.releaseId);
      const project = await getProject(e.projectId);
      if (!r || !project) return;
      const a = stageAnnouncement(e.stage, r, e.reason);
      await announce({ projectId: project.id, kind: 'info', status: a.status, title: `${project.name}: feature #${r.number} ${r.title}`, summary: a.summary, action: a.action, ...(a.body ? { body: a.body } : {}) }, true);
    },
    // The task's own branch goes through the same session as a prod-batch conflict: mechanical, then the AI resolver, then the owner.
    sendBackConflict: async (task, feature, why) => {
      // OP #693 C: first a plain git merge of the feature branch into the task branch, no AI, one push. Only a real conflict starts a session.
      const project = await getProject(task.projectId);
      if (project) {
        const head = await github.headSha(repoOf(project), task.branch).catch(() => null);
        const r = await github.mergeBranch(repoOf(project), task.branch, feature.branch, `OpenPocket #${task.id}: merge ${feature.branch} into ${task.branch}`).catch(() => ({ result: 'error' as const }));
        if (featureSyncPlan(r.result) === 'plain') {
          if (r.result === 'merged') await svc.recordBranchUpdated(task.id, head);
          return 'updated';
        }
      }
      await svc.continueTask(task.id, `Feature #${feature.number} (${feature.title}): ${why}. Merge the latest feature branch (${feature.branch}) into this branch, resolve the conflicts keeping both sides, run the checks and commit.`, [], 'auto');
    },
    taskApproved: async (taskId) => { await svc.releaseDependentsOf(taskId); },
    // OP #757: main when it changed files this feature also changes; a feature that is already going out. Branches only, never a guess.
    mergeFirst: async (r) => {
      const project = await getProject(r.projectId);
      if (!project) return [];
      const { releases, verdicts } = await projectFeatureVerdicts(r.projectId);
      const v = verdicts.get(r.id);
      if (!v || v.kind !== 'merge_first') return [];
      if (v.target === 'main') return [{ branch: r.targetBranch ?? project.defaultBranch, label: r.targetBranch ?? project.defaultBranch, files: v.files }];
      const other = releases.find((x) => x.id === (v.target as { featureId: number }).featureId);
      return other ? [{ branch: other.branch, label: v.target.ref, files: v.files }] : [];
    },
    // OP #760: the facts reconcileRelease derives a going-out feature from (service.ts reads GitHub).
    reconcile: {
      merge: (r) => svc.readFeatureMerge(r),
      deploy: (r, sha) => svc.readFeatureDeploy(r, sha),
      rerunFailed: (r, run) => svc.rerunFailedFeatureDeploy(r, run),
    },
    taskLive: async (task, _feature, _sha) => {
      const project = await getProject(task.projectId);
      if (!project) return;
      await updateTask(task.id, { state: 'merged' });
      await svc.setProdState(task, project, 'live', null, { reset: true, keepQueue: true });
    },
  };
}

/** The deploy report for a prod merge commit that is a feature's: the feature and its merged tasks go live together (or it is marked failed). */
export async function featureDeployReported(project: Pick<Project, 'id'>, r: { env: string; sha: string; outcome: string }): Promise<void> {
  if (r.env !== 'prod') return;
  const rel = await releaseByDeploySha(project.id, r.sha);
  if (!rel) return;
  if (r.outcome === 'deployed') await releaseLive(rel.id, await realDeps());
  else if (r.outcome === 'failed') await updateRelease(rel.id, { prodState: 'failed' });
}
