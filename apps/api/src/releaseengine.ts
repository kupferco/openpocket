// Features engine (OP #555, plan #554 part 1): the work. Pure rules are in releases.ts, storage in repos/releases.ts.
// Everything that touches GitHub goes through `GitOps`, so the flows are tested with a fake and the real one is `githubOps`.
// Features are always on for every project (OP #669): there is no switch.
import { featureRef } from './taskrules.js';
import { featureTitle, featureMergeSubject } from './runnames.js';
import { deriveRelease, mayHaveMerged, type DeployReading, type MergeFact } from './featurestate.js';
import { featureChecksGate, type FeatureChecksGate } from './featurechecks.js';
import { approvedByTrailers, type Member } from './approvals.js';
import { can, isRole } from './permissions.js';
import * as gh from './github.js';
import { getProject } from './repos/projects.js';
import {
  addReleaseEvent, addTaskToRelease, listReleaseEvents, releasesToReconcile, openTaskPullsOnDefaultBranch, openTasksWithoutRelease, withBackfillLock, claimGoingOut, claimStagingSlot, createRelease, getRelease, getReleaseTask, listReleaseTasks, listReleases, releaseComments,
  releaseOfTask, removeTaskFromRelease, setReleaseTaskState, updateRelease, type Release,
} from './repos/releases.js';
import { getLayeredSettings } from './repos/settings.js';
import { getTask, getTasksByIds, type Task } from './repos/tasks.js';
import {
  STAGING_BRANCH, backBlocker, catchUpMessage, effectiveRules, nextForStaging, prodBlocker, qaBlocker, stageAnnouncement, stagingBlocker,
  stagingPullTitle, stagingRevertTitle, type FeatureStageEvent, type StageEventKind,
} from './staging.js';
import {
  afterFeatureRevert, canApproveIntoFeature, cannotJoin, cannotLeave, taskIsGone, cleanFeatureComment, cleanReason, featureCommentEvent, featureRevertPlan,
  featureRevertTitle, mergeMessage, nextHeldBy, releaseBranch, revertTitle, taskFeatureTitle, takeOutPlan,
  type ChecksMode, type ChecksResult, type FeatureCommentEvent,
} from './releases.js';

type Repo = { owner: string; name: string };
const repoOf = (p: { repoOwner: string; repoName: string }): Repo => ({ owner: p.repoOwner, name: p.repoName });

/** The GitHub work, injectable. Merges are merge commits, never squash. */
export interface GitOps {
  ensureBranch(repo: Repo, branch: string, from: string): Promise<void>;
  openPull(repo: Repo, head: string, base: string, title: string, body: string): Promise<{ number: number; url: string }>;
  /** Point an open pull request at another base (a task's PR goes to its feature branch). Optional: a missing one leaves the base as it is. */
  retargetPull?(repo: Repo, number: number, base: string): Promise<{ ok: boolean; base: string | null; changed?: boolean; message?: string }>;
  mergePull(repo: Repo, number: number, title: string, body?: string): Promise<{ ok: boolean; message: string; sha?: string; conflict?: boolean }>;
  headSha(repo: Repo, branch: string): Promise<string | null>;
  /** Merge one branch into another with a merge commit (staging catching up with main after prod). */
  mergeBranch(repo: Repo, base: string, head: string, message: string): Promise<{ result: 'merged' | 'nothing' | 'conflict' | 'error'; sha?: string; message?: string }>;
  revertMerge(repo: Repo, branch: string, mergeSha: string, message: string): Promise<{ result: 'reverted' | 'conflict' | 'error'; sha?: string; message?: string }>;
  comment(repo: Repo, pr: number, body: string): Promise<void>;
  /** The paths a task's pull request changes, for the agent's never-approve list. Empty when unknown. */
  files(repo: Repo, prNumber: number): Promise<string[]>;
  /** The checks of a commit (null when GitHub did not answer). Optional: a missing reader skips the gate. */
  checks?(repo: Repo, sha: string): Promise<{ total: number; passed: number; failed: string[]; pending: string[] } | null>;
}

export const githubOps: GitOps = {
  ensureBranch: gh.ensureBranch,
  openPull: gh.openPullInto,
  retargetPull: gh.retargetPull,
  mergePull: gh.mergePull,
  headSha: gh.headSha,
  mergeBranch: gh.mergeBranch,
  revertMerge: gh.revertMergeCommit,
  comment: gh.commentOnPull,
  files: async (repo, n) => (await gh.pullFiles(repo, n))?.map((f) => f.path) ?? [],
  checks: gh.readChecks,
};

export interface EngineDeps {
  git: GitOps;
  /** One feature.comment event to the existing notification dispatch. The dispatch decides who hears about it and how. */
  raiseComment(e: FeatureCommentEvent): Promise<void>;
  /** One event per stage (ready for QA, QA approved, sent back, ...) to the same dispatch; it decides who hears about it. */
  raiseStage(e: FeatureStageEvent): Promise<void>;
  /** A merged task goes back to the conflict resolver (mechanical, then AI) on its own branch; the owner is asked after that. */
  sendBackConflict(task: Task, feature: Release, why: string): Promise<void | 'updated'>;
  /** Tasks of a feature that went live: the same one deploy marks each member task live. */
  taskLive?(task: Task, feature: Release, sha: string): Promise<void>;
  /** OP #746: a task was approved into the feature; what waits for it to be ready or merged can start now. */
  taskApproved?(taskId: number): Promise<void>;
  /**
   * OP #757: what must be merged into this feature's branch before it goes out: main when it changed files the feature also changes,
   * and a feature that is already going out. Empty or missing: nothing to bring in.
   */
  mergeFirst?(r: Release): Promise<{ branch: string; label: string; files: string[] }[]>;
  /**
   * OP #760: what GitHub says about a feature that went out. `merge`: is the release branch merged into its target (release PR merged, or
   * its commit contained in the target), with the merge commit; null when GitHub did not answer. `deploy`: the production run for the merge
   * commit, a later run that carries it, runs still active and how many runs of any workflow exist for the commit; null when unreadable.
   * `rerunFailed` re-runs a failed deploy's failed jobs once (a hiccup) and says whether it did. Without `merge` nothing is derived.
   */
  reconcile?: {
    merge(r: Release): Promise<MergeFact | null>;
    deploy(r: Release, sha: string): Promise<DeployReading | null>;
    rerunFailed?(r: Release, run: { id?: number; url?: string | null }): Promise<boolean>;
  };
}

export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; reason: string; conflict?: boolean };
const fail = (reason: string, conflict = false): { ok: false; reason: string; conflict?: boolean } => ({ ok: false, reason, ...(conflict ? { conflict } : {}) });

export interface Actor { userId: number | null; member: Member }

// ---- Settings -------------------------------------------------------------------------------------------------------

export interface FeatureSettings { useStaging: boolean; requireQa: boolean; checksMode: ChecksMode }

export async function featureSettings(projectId: number): Promise<FeatureSettings> {
  const s = (await getLayeredSettings(projectId))?.settings ?? {};
  const useStaging = s.use_staging === true;
  return { useStaging, requireQa: useStaging && s.require_qa === true, checksMode: (s.checks_mode as ChecksMode) ?? 'full' };
}

// ---- Making features ----------------------------------------------------------------------------

/** A feature the people made. */
export async function createFeature(projectId: number, title: string, actor: Actor, taskIds: number[] = []): Promise<Release> {
  const name = title.trim();
  if (!name) throw new Error('A feature needs a name.');
  const project = await getProject(projectId);
  if (!project) throw new Error('No such project.');
  const r = await createRelease(projectId, name, { userId: actor.userId, branchFor: (n) => releaseBranch(n, name), targetBranch: project.defaultBranch });
  for (const id of taskIds) {
    const res = await addTask(r.id, id, actor);
    if (!res.ok) throw new Error(res.reason);
  }
  return r;
}

/**
 * OP #696: every task lives in a feature, at every creation entry point. `chosen` is a feature the owner picked; without one the task gets a
 * feature named after it. The feature's branch `release/<n>-<slug>` is made from the default branch right then (best effort: it is made
 * again when the task's PR opens), and the task's work starts from the feature head (`tasks.base_branch`), unless something else
 * already says where it starts (a kept sketch, an after_ready blocker).
 */
export async function featureFor(taskId: number, chosen: number | null | undefined, userId: number | null = null, deps: Pick<EngineDeps, 'git'> | null = null): Promise<Release> {
  const task = await getTask(taskId);
  if (!task) throw new Error('No such task.');
  let r = await releaseOfTask(taskId);
  if (!r) {
    if (chosen) {
      const joined = await joinAtCreation(chosen, taskId, userId);
      if (!joined.ok) throw new Error(joined.reason);
      r = await releaseOfTask(taskId);
    } else {
      const project = await getProject(task.projectId);
      r = await createRelease(task.projectId, taskFeatureTitle(task.title), { userId, branchFor: (n) => releaseBranch(n, task.title), targetBranch: project?.defaultBranch ?? null });
      await addTaskToRelease(r.id, task.projectId, taskId);
    }
  }
  if (!r) throw new Error('The task has no feature.');
  const project = await getProject(task.projectId);
  if (project && deps) await deps.git.ensureBranch(repoOf(project), r.branch, r.targetBranch ?? project.defaultBranch).catch((err) => console.error(`feature branch ${r!.branch} not made yet`, (err as Error).message));
  return r;
}

/** Where a task's pull request goes: its feature's branch. Null only when it has no feature (never, once featureFor ran). */
export async function prBaseFor(taskId: number): Promise<string | null> {
  return (await releaseOfTask(taskId))?.branch ?? null;
}

/** An open task PR that targets something other than its feature branch is pointed at it (once, quietly). Returns whether it moved. */
export async function retargetTaskPull(task: Task, r: Release, deps: Pick<EngineDeps, 'git'>): Promise<boolean> {
  const project = await getProject(task.projectId);
  if (!project || !task.prNumber || !deps.git.retargetPull) return false;
  const repo = repoOf(project);
  await deps.git.ensureBranch(repo, r.branch, r.targetBranch ?? project.defaultBranch);
  const res = await deps.git.retargetPull(repo, task.prNumber, r.branch);
  if (!res.ok || res.changed === false) return false;
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', taskId: task.id, actorUserId: null, body: `Pull request #${task.prNumber} now targets ${r.branch}.` });
  return true;
}

/**
 * Migration, one idempotent step at start (replaces the older one-task backfill): every open task with no feature gets one, and every open task PR
 * that targets the default branch is retargeted to its feature branch. Tasks already merged into their feature, or into main and waiting
 * for the deploy, are not touched. Safe to run twice and on two instances.
 */
export async function backfillFeatures(deps: Pick<EngineDeps, 'git'> | null = null): Promise<{ made: number; retargeted: number }> {
  const done = await withBackfillLock(async () => {
    let made = 0; let retargeted = 0;
    for (const id of await openTasksWithoutRelease()) {
      try { await featureFor(id, null, null, deps); made++; } catch (err) { console.error(`feature backfill failed for task ${id}`, err); }
    }
    if (deps?.git.retargetPull) {
      for (const id of await openTaskPullsOnDefaultBranch()) {
        try {
          const t = await getTask(id); const r = await releaseOfTask(id);
          if (t && r && await retargetTaskPull(t, r, deps)) retargeted++;
        } catch (err) { console.error(`retarget of task ${id} failed`, err); }
      }
    }
    return { made, retargeted };
  });
  return done ?? { made: 0, retargeted: 0 };
}

// ---- Joining and leaving --------------------------------------------------------------------------------------------

export async function addTask(releaseId: number, taskId: number, actor: Actor, deps: Pick<EngineDeps, 'git'> | null = null): Promise<Outcome> {
  const r = await getRelease(releaseId);
  const t = await getTask(taskId);
  if (!r || !t) return fail('No such feature or task.');
  const old = await getReleaseTask(taskId);
  if (old?.state === 'in_feature') return fail('This task is merged into another feature. Take it out first.');
  const why = cannotJoin({ id: t.id, projectId: t.projectId, state: t.state, prodState: t.prodState, runActive: t.runActive, followups: t.followups.length, releaseId: (await releaseOfTask(t.id))?.id ?? null }, r);
  if (why) return fail(why);
  const prev = await releaseOfTask(t.id);
  await addTaskToRelease(r.id, t.projectId, t.id);
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_added', taskId, actorUserId: actor.userId });
  // Its old feature stays until the owner acts, even when it is now empty (OP #696, Q6).
  if (deps && t.prNumber && t.state !== 'merged') await retargetTaskPull(t, r, deps).catch((err) => console.error('retarget on join failed', (err as Error).message));
  return { ok: true };
}

/**
 * Move a task to another feature (OP #680). Merged into its feature: that merge is reverted first (Take out), then it joins the other
 * feature waiting for approval. `target` is an open feature or a new one by name. Nothing else changes for a task that is not merged.
 */
export async function moveTask(taskId: number, target: { featureId: number } | { newTitle: string }, actor: Actor, deps: EngineDeps): Promise<Outcome<{ featureId: number; revertedMerge: boolean }>> {
  const rtask = await getReleaseTask(taskId);
  const t = await getTask(taskId);
  if (!rtask || !t) return fail('This task is not in a feature.');
  let to: Release | null = null;
  if ('featureId' in target) {
    to = await getRelease(target.featureId);
    if (!to) return fail('No such feature.');
    if (to.id === rtask.releaseId) return fail('This task is already in that feature.');
    const why = cannotJoin({ id: t.id, projectId: t.projectId, state: t.state, prodState: t.prodState, runActive: t.runActive, followups: t.followups.length, releaseId: rtask.releaseId }, to);
    if (why) return fail(why);
  } else if (!target.newTitle.trim()) return fail('A feature needs a name.');
  const merged = rtask.state === 'in_feature';
  if (merged) {
    const out = await takeOut(taskId, actor, deps, 'Moved to another feature');
    if (!out.ok) return out;
  }
  if (!to) to = await createFeature(t.projectId, (target as { newTitle: string }).newTitle, actor);
  const res = await addTask(to.id, taskId, actor, deps);
  if (!res.ok) return res;
  return { ok: true, featureId: to.id, revertedMerge: merged };
}

/** A task made for a feature joins it as it is created (it is queued, which only blocks joining later). */
export async function joinAtCreation(releaseId: number, taskId: number, userId: number | null): Promise<Outcome> {
  const r = await getRelease(releaseId);
  const t = await getTask(taskId);
  if (!r || !t) return fail('No such feature or task.');
  if (r.projectId !== t.projectId) return fail('A feature belongs to one project, and this task is in another.');
  if (r.state !== 'open') return fail('This feature is not open, so no task can join it.');
  if (r.stage !== 'building') return fail('This feature is on staging, so no task can join it. Move it Back to Building first.');
  await addTaskToRelease(r.id, t.projectId, t.id);
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_added', taskId, actorUserId: userId });
  return { ok: true };
}

/** The feature's task rows, each marked `gone` when its task is closed or archived (OP #707). Gone tasks never count as waiting. */
export async function markGone<T extends { taskId: number }>(rts: T[]): Promise<(T & { gone: boolean })[]> {
  const by = new Map((await getTasksByIds(rts.map((rt) => rt.taskId))).map((t) => [t.id, t]));
  return rts.map((rt) => { const t = by.get(rt.taskId); return { ...rt, gone: t ? taskIsGone(t, (rt as { state?: string }).state as never) : true }; });
}

/**
 * Out of this feature (OP #707). Never makes a feature: a closed or archived task just leaves and ends with no feature, nothing
 * deploys. An open task must be moved to an existing feature the owner picks (`toFeatureId`), else it is refused and asked to pick.
 */
export async function removeTask(taskId: number, actor: Actor, deps: EngineDeps | null = null, toFeatureId?: number | null): Promise<Outcome> {
  const rtask = await getReleaseTask(taskId);
  const t = await getTask(taskId);
  if (!rtask || !t) return fail('This task is not in a feature.');
  const why = cannotLeave({ runActive: t.runActive, followups: t.followups.length, state: t.state, archiveOverride: t.archiveOverride }, rtask.state);
  if (why) return fail(why);
  if (!taskIsGone(t)) {
    if (!toFeatureId) return fail('Every task lives in a feature. Pick the existing feature to move it to; nothing is made for it.');
    if (!deps) return fail('Moving a task needs GitHub access here.');
    const moved = await moveTask(taskId, { featureId: toFeatureId }, actor, deps);
    return moved.ok ? { ok: true } : moved;
  }
  const r = await getRelease(rtask.releaseId);
  await removeTaskFromRelease(taskId);
  if (r) await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_removed', taskId, actorUserId: actor.userId });
  return { ok: true };
}

// ---- The two approval points: task into the feature, then the feature ----------------------------------------------

function checksResult(t: Task): ChecksResult {
  const c = (t.checks ?? '').toLowerCase();
  if (c.startsWith('pass') || c === 'success' || c === 'ok') return 'passed';
  if (c.startsWith('fail')) return 'failed';
  if (c.startsWith('pend') || c.startsWith('run')) return 'pending';
  return 'not_run';
}

/** Approve a task into its feature: a real PR task-branch to feature-branch, merged with a merge commit (never squash). */
export async function approveIntoFeature(taskId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown): Promise<Outcome<{ sha: string | null }>> {
  const reason = cleanReason(reasonRaw);
  const t = await getTask(taskId);
  const rtask = await getReleaseTask(taskId);
  const r = rtask ? await getRelease(rtask.releaseId) : null;
  if (!t || !rtask || !r) return fail('This task is not in a feature.');
  const project = await getProject(t.projectId);
  if (!project) return fail('No such project.');
  const fs = await featureSettings(project.id);
  const mode: ChecksMode = fs.checksMode;
  const verdict = canApproveIntoFeature({
    member: actor.member, releaseState: r.state, releaseStage: r.stage, taskState: rtask.state, taskRunning: t.runActive, checksMode: mode, checks: checksResult(t),
    risk: t.riskScore ?? 0, kind: t.kind, files: t.prNumber ? await deps.git.files(repoOf(project), t.prNumber) : [], creatorId: t.userId, projectRiskLimit: project.autopilot.riskThreshold, taskType: t.taskType,
  });
  if (!verdict.ok) return fail(verdict.reason);

  const repo = repoOf(project);
  const base = project.defaultBranch;
  await deps.git.ensureBranch(repo, r.branch, base);
  // OP #696: a task has one pull request and it already targets the feature branch; it is merged as it is. A task whose PR still
  // points elsewhere is pointed at the feature first; one with no PR (an older path) gets one now.
  let pr: { number: number; url?: string };
  if (t.prNumber) {
    await deps.git.retargetPull?.(repo, t.prNumber, r.branch);
    pr = { number: t.prNumber };
  } else {
    pr = await deps.git.openPull(repo, t.branch, r.branch, `${t.ref}: ${t.title} into feature #${r.number}`, `Merges ${t.ref} into feature #${r.number} (${r.title}).${reason ? `\n\nReason: ${reason}` : ''}`);
  }
  const approver = actor.member.agent ? 'OpenPocket agent' : `user ${actor.userId}`;
  const msg = mergeMessage({ taskRef: t.ref, taskTitle: t.title, featureNumber: r.number, reason, approvedBy: [approver] });
  const merged = await deps.git.mergePull(repo, pr.number, msg.title, `${msg.body}${msg.body ? '\n' : ''}${approvedByTrailers([approver])}`.trim());
  if (!merged.ok) {
    if (merged.conflict) {
      await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', taskId, actorUserId: actor.userId, body: merged.message });
      // OP #693 C: a clean update from the feature branch needs no AI; only a real conflict goes to the resolver.
      const how = await deps.sendBackConflict(t, r, 'it conflicts with what is already in the feature');
      if (how === 'updated') return fail('The task branch was brought up to date with the feature without any conflict. Its checks run again on the new commit; approve it again when they pass.', true);
      return fail('This task conflicts with the feature. It was sent to the conflict resolver; approve it again when that is done.', true);
    }
    return fail(`GitHub would not merge it: ${merged.message}`);
  }
  await setReleaseTaskState(taskId, 'in_feature', merged.sha ?? null);
  await updateRelease(r.id, { prNumber: r.prNumber, headSha: merged.sha ?? r.headSha });
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_approved', taskId, actorUserId: actor.userId, reason });
  await deps.taskApproved?.(taskId).catch((err) => console.error(`release of what waits for #${taskId} failed`, err));
  return { ok: true, sha: merged.sha ?? null };
}

/** Reject: the task stays listed, greyed out, with Put back in. Nothing merges. */
export async function rejectFromFeature(taskId: number, actor: Actor, reasonRaw?: unknown): Promise<Outcome> {
  const reason = cleanReason(reasonRaw);
  const rtask = await getReleaseTask(taskId);
  const r = rtask ? await getRelease(rtask.releaseId) : null;
  if (!rtask || !r) return fail('This task is not in a feature.');
  if (rtask.state !== 'waiting') return fail(rtask.state === 'in_feature' ? 'It is already merged into the feature. Use Take out.' : 'It was already rejected or taken out.');
  await setReleaseTaskState(taskId, 'rejected');
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_rejected', taskId, actorUserId: actor.userId, reason });
  return { ok: true };
}

/** Put back in: a rejected or taken-out task is waiting for a decision again. */
export async function putBackIn(taskId: number, actor: Actor): Promise<Outcome> {
  const rtask = await getReleaseTask(taskId);
  const r = rtask ? await getRelease(rtask.releaseId) : null;
  if (!rtask || !r) return fail('This task is not in a feature.');
  if (rtask.state !== 'rejected' && rtask.state !== 'taken_out') return fail('Only a rejected or taken-out task can be put back in.');
  if (r.state !== 'open') return fail('The feature is not open any more.');
  await setReleaseTaskState(taskId, 'waiting');
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_put_back', taskId, actorUserId: actor.userId });
  return { ok: true };
}

/**
 * Take out: reverts the task's merge commit on the feature branch. The checks re-run on the feature branch's new head
 * and the owner is asked before the feature goes on. When later merges make it more than an exact undo, it goes to the
 * conflict resolver and then the owner, and the task stays in the feature until that is done.
 */
export async function takeOut(taskId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown): Promise<Outcome<{ sha: string | null }>> {
  const reason = cleanReason(reasonRaw);
  const rtask = await getReleaseTask(taskId);
  const r = rtask ? await getRelease(rtask.releaseId) : null;
  const t = await getTask(taskId);
  if (!rtask || !r || !t) return fail('This task is not in a feature.');
  // OP #730: a closed or archived task that never merged has nothing to revert. Taking it out leaves the feature and makes it Stale; no feature is made for it.
  if (taskIsGone(t, rtask.state)) {
    await removeTaskFromRelease(taskId);
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_removed', taskId, actorUserId: actor.userId, reason });
    return { ok: true, sha: null };
  }
  const plan = takeOutPlan(rtask);
  if (!plan.ok) return fail(plan.reason);
  if (r.state !== 'open') return fail('The feature is going out. Take the task out after it is live, with a revert of the feature.');
  if (r.stage !== 'building') return fail('The feature is on staging. Move it Back to Building first, then take the task out.');
  const project = await getProject(t.projectId);
  if (!project) return fail('No such project.');
  const res = await deps.git.revertMerge(repoOf(project), r.branch, plan.mergeSha, revertTitle(t.ref, r.number));
  if (res.result === 'conflict') {
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', taskId, actorUserId: actor.userId, body: res.message ?? 'The revert conflicts.' });
    await deps.sendBackConflict(t, r, 'taking it out of the feature conflicts with later merges');
    return fail(`Taking it out conflicts: ${res.message ?? 'later tasks were merged after it'}. The conflict resolver has it; you are asked after that.`, true);
  }
  if (res.result === 'error') return fail(`GitHub would not revert it: ${res.message ?? 'unknown error'}`);
  await setReleaseTaskState(taskId, 'taken_out', null);
  await updateRelease(r.id, { headSha: res.sha ?? r.headSha });
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'task_taken_out', taskId, actorUserId: actor.userId, reason });
  return { ok: true, sha: res.sha ?? null };
}

// ---- Going out: one feature at a time -------------------------------------------------------------------------------

/**
 * Next to prod: the feature PR merges into the target branch (a merge commit) and the normal pipeline deploys it.
 * Several features may go out close together: they merge one after the other and GitHub queues their deploys (OP #669).
 * With staging on the stage chain decides (`prodBlocker`): QA-required features need QA's approval first; with QA off the
 * feature may skip staging (`skipStaging`: prod first, then staging catches up). Going out frees the staging slot.
 */
export async function goOut(releaseId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown, opts: { skipStaging?: boolean } = {}): Promise<Outcome<{ queued?: boolean; sha?: string | null }>> {
  const reason = cleanReason(reasonRaw);
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  const project = await getProject(r.projectId);
  if (!project) return fail('No such project.');
  // OP #760: a release that is already merged into main is never merged again. What GitHub says decides, not the stored state.
  if (mayHaveMerged(r)) {
    const rec = await reconcileRelease(r.id, deps);
    const now = await getRelease(r.id);
    if (rec.merged && now) return { ok: true, sha: now.mergeSha };
  }
  const cur = (await getRelease(r.id)) ?? r;
  if (cur.state !== 'open') return fail(cur.state === 'going_out' ? 'This feature is already going out.' : `This feature is ${cur.state}.`);
  const tasks = await listReleaseTasks(r.id);
  const held = nextHeldBy(await markGone(tasks));
  if (held) return fail(held);
  const fs = await featureSettings(r.projectId);
  const blocked = prodBlocker(effectiveRules(fs), r.stage, opts.skipStaging === true);
  if (blocked) return fail(blocked);

  // OP #757 + #759: bring in what must come first (once), then the one full check of the feature: main is merged in (once per request,
  // not again while it waits) and the feature's pull request is opened, which starts the full checks on the merged result.
  if (r.prodState !== 'checking') {
    const brought = await bringIn(r, project, actor, deps, reason);
    if (brought.kind === 'conflict') return fail(brought.line, true);
    const prep = await prepareFullCheck(r, project, actor, deps);
    if (prep) return fail(prep.message, true);
  }

  const gate = await checksGate(r, project, deps);
  if (gate?.action === 'failed') {
    await updateRelease(r.id, { goOutRequestedAt: null, prodState: null });
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', actorUserId: actor.userId, reason, body: gate.line });
    return fail(gate.line);
  }
  if (gate?.action === 'wait') {
    await markWaitingForChecks(r, actor.userId, reason, gate.line);
    return { ok: true, queued: true };
  }

  // No lock of ours: GitHub's `deploy-production` concurrency group queues the deploys of one project (OP #669).
  // The claim is per feature only: a second tap on the same feature cannot start it twice.
  if (!(await claimGoingOut(r.id))) return fail('This feature is already going out.');
  return startGoingOut(r, project, actor, deps, reason);
}

type BringIn = { kind: 'nothing' } | { kind: 'merged'; line: string } | { kind: 'conflict'; line: string };

/**
 * OP #757 (plan #752, Q6): merges what the engine says must come first into the feature branch, with merge commits: main when it
 * changed files the feature also changes, and a feature that is already going out. A clean merge returns `merged` and the caller waits
 * for the checks of the new head (they run once, on the merged result, never before). A conflict is told to the owner with the files;
 * nothing is merged half way (GitHub refuses a conflicting merge as a whole).
 */
async function bringIn(r: Release, project: NonNullable<Awaited<ReturnType<typeof getProject>>>, actor: Actor | null, deps: EngineDeps, reason: string | null): Promise<BringIn> {
  const sources = (await deps.mergeFirst?.(r).catch(() => [])) ?? [];
  if (!sources.length) return { kind: 'nothing' };
  const repo = repoOf(project);
  const done: string[] = [];
  for (const s of sources) {
    const res = await deps.git.mergeBranch(repo, r.branch, s.branch, `Merge ${s.branch} into feature #${r.number}`).catch(() => ({ result: 'error' as const, message: undefined }));
    if (res.result === 'merged') { done.push(s.label); continue; }
    if (res.result === 'nothing') continue;
    const files = s.files.slice(0, 3).join(', ');
    const line = res.result === 'conflict'
      ? `${s.label} conflicts with this feature${files ? ` (${files})` : ''}${done.length ? `; ${done.join(' and ')} was merged first` : ''}. Resolve it on the feature branch, then send the feature on again.`
      : `Could not bring ${s.label} into the feature branch (${'message' in res && res.message ? res.message : 'GitHub did not accept the merge'}). Try again.`;
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', actorUserId: actor?.userId ?? null, reason, body: line });
    return { kind: 'conflict', line };
  }
  if (!done.length) return { kind: 'nothing' };
  const line = `${done.join(' and ')} was merged into the feature branch first. The feature goes out by itself when the checks pass on the merged result.`;
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', actorUserId: actor?.userId ?? null, reason, body: line });
  return { kind: 'merged', line };
}

/** "Bring in main now": the same merge, without sending the feature on. The checks of the new head run by themselves. */
export async function bringInNow(releaseId: number, actor: Actor, deps: EngineDeps): Promise<Outcome<{ merged: boolean; line: string }>> {
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  if (r.state !== 'open') return fail(r.state === 'going_out' ? 'This feature is already going out.' : `This feature is ${r.state}.`);
  const project = await getProject(r.projectId);
  if (!project) return fail('No such project.');
  const b = await bringIn(r, project, actor, deps, null);
  if (b.kind === 'conflict') return fail(b.line, true);
  if (b.kind === 'merged') return { ok: true, merged: true, line: b.line };
  return { ok: true, merged: false, line: 'Nothing to bring in: main changed none of the files this feature changes.' };
}

/**
 * The sweep step: an open feature that is ready to go out (every task approved into it, not yet asked to go out) gets main brought in
 * early, so its checks run once on the merged result before anyone taps Next. Returns the features it merged into.
 */
export async function bringInForReady(projectId: number, deps: EngineDeps): Promise<number[]> {
  const project = await getProject(projectId);
  if (!project || !deps.mergeFirst) return [];
  const done: number[] = [];
  for (const r of (await listReleases(projectId)).filter((x) => x.state === 'open' && !x.goOutRequestedAt)) {
    const rows = await markGone(await listReleaseTasks(r.id));
    if (rows.some((x) => !x.gone && x.state === 'waiting') || !rows.some((x) => !x.gone && x.state === 'in_feature')) continue; // a task still waits, or none is in it yet
    const b = await bringIn(r, project, null, deps, null);
    if (b.kind === 'merged') done.push(r.id);
  }
  return done;
}

/**
 * Merge the target branch into the feature branch, then open the feature's pull request so its full checks run once on the
 * merged result. Null = ready to wait for the checks; otherwise the conflict or error to tell the owner.
 */
async function prepareFullCheck(r: Release, project: NonNullable<Awaited<ReturnType<typeof getProject>>>, actor: Actor | null, deps: EngineDeps): Promise<{ message: string } | null> {
  const repo = repoOf(project);
  const target = r.targetBranch ?? project.defaultBranch;
  const upd = await deps.git.mergeBranch(repo, r.branch, target, `Merge ${target} into feature #${r.number}`).catch(() => ({ result: 'error' as const, message: undefined as string | undefined }));
  if (upd.result === 'conflict') {
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', actorUserId: actor?.userId ?? null, body: upd.message ?? `The feature conflicts with ${target}.` });
    return { message: `The feature conflicts with ${target}. Bring ${target} into the feature branch and try again.` };
  }
  if (upd.result === 'error') return { message: `GitHub would not bring ${target} into the feature branch: ${upd.message ?? 'unknown error'}` };
  try {
    await deps.git.openPull(repo, r.branch, target, `Feature #${r.number}: ${r.title}`, `Feature #${r.number} (${r.title}). One deploy for every task in it.`);
  } catch (err) {
    return { message: (err as Error).message };
  }
  return null;
}

/** The checks of the feature branch head: the full run on the whole branch, for every feature (OP #696). Null: nothing to wait for. */
async function checksGate(r: Release, project: NonNullable<Awaited<ReturnType<typeof getProject>>>, deps: EngineDeps): Promise<FeatureChecksGate | null> {
  if (!deps.git.checks) return null;
  const repo = repoOf(project);
  const head = await deps.git.headSha(repo, r.branch);
  if (!head) return null;
  const c = await deps.git.checks(repo, head);
  if (!c) return { action: 'wait', line: 'Could not read the feature branch’s checks from GitHub yet. It goes out by itself when they pass.' };
  return featureChecksGate({ ...c, requestedAt: r.goOutRequestedAt ? Date.parse(r.goOutRequestedAt) : null, now: Date.now() });
}

/** Asked to go out, but the checks are not done: it stays asked (the sweep sends it on), and says what it waits for once. */
async function markWaitingForChecks(r: Release, userId: number | null, reason: string | null, line: string): Promise<void> {
  const first = r.prodState !== 'checking';
  await updateRelease(r.id, { goOutRequestedAt: r.goOutRequestedAt ? new Date(r.goOutRequestedAt) : new Date(), prodState: 'checking', stagingState: r.stagingState === 'queued' ? null : r.stagingState, stagingRequestedAt: null });
  if (first) await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', actorUserId: userId, reason, body: line });
}

async function startGoingOut(r: Release, project: NonNullable<Awaited<ReturnType<typeof getProject>>>, actor: Actor | null, deps: EngineDeps, reason: string | null): Promise<Outcome<{ queued?: boolean; sha?: string | null }>> {
  const repo = repoOf(project);
  const target = r.targetBranch ?? project.defaultBranch;
  try {
    const fref = featureRef(project.code, r.number);
    const pr = await deps.git.openPull(repo, r.branch, target, featureTitle(fref, r.title), `Feature #${r.number} (${r.title}). One deploy for every task in it.`);
    const merged = await deps.git.mergePull(repo, pr.number, featureMergeSubject(fref, r.title, target), reason ? `Reason: ${reason}` : undefined);
    if (!merged.ok) {
      await updateRelease(r.id, { state: 'open', goingOutAt: null });
      if (merged.conflict) {
        // Main moved (another feature landed first): bring it into the feature branch once, then wait for the checks and go again.
        const upd = await deps.git.mergeBranch(repo, r.branch, target, `Merge ${target} into feature #${r.number}`).catch(() => ({ result: 'error' as const }));
        if (upd.result === 'merged') {
          await updateRelease(r.id, { goOutRequestedAt: new Date(), prodState: 'checking' });
          await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', actorUserId: actor?.userId ?? null, body: `${target} moved on. It was merged into the feature branch; the feature goes out by itself when its checks pass.` });
          return { ok: true, queued: true };
        }
        await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', actorUserId: actor?.userId ?? null, body: merged.message });
        return fail(`The feature conflicts with ${target}. Bring ${target} into the feature branch and try again.`, true);
      }
      return fail(`GitHub would not merge the feature: ${merged.message}`);
    }
    await updateRelease(r.id, { prNumber: pr.number, mergeSha: merged.sha ?? null, deploySha: merged.sha ?? null, targetBranch: target, prodState: 'deploying', stagingState: null, stagingRequestedAt: null });
    if (r.stagingState === 'on_staging') await startNextForStaging(r.projectId, deps, actor); // the slot is free: the next feature goes in
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'deployed', actorUserId: actor?.userId ?? null, reason, body: null });
    return { ok: true, sha: merged.sha ?? null };
  } catch (err) {
    await updateRelease(r.id, { state: 'open', goingOutAt: null });
    throw err;
  }
}

/**
 * OP #760: ONE place that decides where a feature that went out stands. Derived from GitHub every time (release merged? deploy run and its
 * result? will none run?), never only from events. A merged release is never Building again and never opens a new pull request: it follows
 * its deploy run (Live on success, failed with the reason otherwise) or, when the project's deploy workflow ran nothing for the merge commit,
 * it simply goes Live. Impossible stored combinations (open with a merge sha, deploying without a run) are corrected from the derived state.
 * Called by the sweep, when a feature page or the Features table opens, and before Approve. Idempotent; GitHub unreadable changes nothing.
 */
export async function reconcileRelease(releaseId: number, deps: EngineDeps): Promise<{ changed: boolean; merged: boolean; state: string }> {
  const r = await getRelease(releaseId);
  if (!r) return { changed: false, merged: false, state: 'closed' };
  if (!deps.reconcile) return { changed: false, merged: r.state === 'live', state: r.state };
  const settled = r.state === 'live' || r.state === 'closed';
  const merge = settled || !mayHaveMerged(r) ? null : await deps.reconcile.merge(r).catch(() => null);
  const sha = merge?.sha ?? r.mergeSha ?? r.deploySha;
  const deploy = merge?.merged && sha ? await deps.reconcile.deploy(r, sha).catch(() => null) : null;
  const d = deriveRelease(r, merge, deploy, Date.now());
  const merged = r.state === 'live' || (merge?.merged ?? false);
  if (d.state === 'live' && r.state !== 'live') {
    // Went live: the same step a deploy report takes (state, History line, member tasks, the next waiting feature).
    const { state: _s, stage: _g, prodState: _p, ...facts } = d.patch;
    if (Object.keys(facts).length) await updateRelease(r.id, facts);
    await releaseLive(r.id, deps);
    return { changed: true, merged: true, state: 'live' };
  }
  const patch = { ...d.patch };
  if (d.state === 'going_out' && r.state === 'open' && r.goingOutAt === null) Object.assign(patch, { goingOutAt: new Date() });
  if (d.state === 'going_out' && d.patch.prodState === 'failed' && deploy?.run && d.failedRun && deps.reconcile.rerunFailed
      && !(await listReleaseEvents(r.id)).some((e) => e.body?.startsWith(RERUN_NOTE)) && await deps.reconcile.rerunFailed(r, deploy.run).catch(() => false)) {
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: `${RERUN_NOTE} (${deploy.run.url ?? 'run'}). If it fails again the feature stays failed until the deploy is retried.` });
    patch.prodState = 'deploying';
  }
  if (!Object.keys(patch).length) return { changed: false, merged, state: r.state };
  await updateRelease(r.id, patch);
  if (d.note && !(await listReleaseEvents(r.id)).some((e) => e.body === d.note)) await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: d.note });
  if (patch.state === 'open') await startWaitingFeatures(r.projectId, deps);
  return { changed: true, merged, state: patch.state ?? r.state };
}
export const RERUN_NOTE = 'The production deploy failed. Its failed jobs were re-run once';

/** Every feature of a project (or all) that may have gone out, reconciled one by one; a failure of one never stops the others. */
export async function reconcileReleases(deps: EngineDeps, projectId?: number): Promise<number> {
  let changed = 0;
  for (const r of await releasesToReconcile(projectId)) {
    try { if ((await reconcileRelease(r.id, deps)).changed) changed++; } catch (err) { console.error(`feature ${r.id} could not be reconciled`, err); }
  }
  return changed;
}

/** The deploy of the feature's merge commit succeeded: the feature and all its merged tasks are live together; the next waiting feature starts. */
export async function releaseLive(releaseId: number, deps: EngineDeps): Promise<{ next: number | null }> {
  const r = await getRelease(releaseId);
  if (!r) return { next: null };
  await updateRelease(r.id, { state: 'live', stage: 'live', prodState: 'live' });
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'live' });
  await catchUpStaging(r, deps);
  if (deps.taskLive) for (const rt of await listReleaseTasks(r.id)) {
    const t = rt.state === 'in_feature' ? await getTask(rt.taskId) : null;
    if (t) await deps.taskLive(t, r, r.deploySha ?? '');
  }
  return { next: (await startWaitingFeatures(r.projectId, deps))[0] ?? null };
}

/**
 * Features that asked to go out and wait only for their checks start, oldest request first. Called by the sweep and after a
 * feature is live. Nothing else holds them: several features go out one after the other and GitHub queues their deploys.
 */
export async function startWaitingFeatures(projectId: number, deps: EngineDeps): Promise<number[]> {
  const project = await getProject(projectId);
  if (!project) return [];
  const waiting = (await listReleases(projectId)).filter((x) => x.state === 'open' && x.goOutRequestedAt)
    .sort((a, b) => Date.parse(a.goOutRequestedAt!) - Date.parse(b.goOutRequestedAt!) || a.id - b.id);
  const started: number[] = [];
  for (const queued of waiting) {
    const gate = await checksGate(queued, project, deps);
    if (gate?.action === 'failed') {
      await updateRelease(queued.id, { goOutRequestedAt: null, prodState: null });
      await addReleaseEvent({ releaseId: queued.id, projectId, kind: 'moved', body: gate.line });
      continue;
    }
    if (gate?.action === 'wait') { await markWaitingForChecks(queued, null, null, gate.line); continue; }
    if (!(await claimGoingOut(queued.id))) continue;
    const res = await startGoingOut((await getRelease(queued.id))!, project, null, deps, null);
    if (res.ok) started.push(queued.id);
  }
  return started;
}

// ---- Whole-feature revert --------------------------------------------------------------------------------------------

/** Adds a commit that undoes the feature on the target branch; the pipeline deploys that. The feature reopens as Building. */
export async function revertFeature(releaseId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown): Promise<Outcome<{ sha: string | null }>> {
  const reason = cleanReason(reasonRaw);
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  const project = await getProject(r.projectId);
  if (!project) return fail('No such project.');
  const plan = featureRevertPlan(r);
  if (!plan.ok) return fail(plan.reason);
  const res = await deps.git.revertMerge(repoOf(project), plan.branch, plan.mergeSha, featureRevertTitle(r.number, r.title));
  if (res.result === 'conflict') {
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', actorUserId: actor.userId, body: res.message ?? 'The revert conflicts.' });
    return fail(`Reverting conflicts: ${res.message ?? `something was merged into ${plan.branch} after the feature`}. Hand it to the conflict resolver, then the owner.`, true);
  }
  if (res.result === 'error') return fail(`GitHub would not revert it: ${res.message ?? 'unknown error'}`);
  const tasks = await listReleaseTasks(r.id);
  const next = afterFeatureRevert(tasks);
  for (let i = 0; i < tasks.length; i++) if (next[i] !== tasks[i]!.state) await setReleaseTaskState(tasks[i]!.taskId, next[i]!, null);
  await updateRelease(r.id, { state: 'open', stage: 'building', prodState: null, mergeSha: null, deploySha: null, prNumber: null, goingOutAt: null, goOutRequestedAt: null });
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'reverted', actorUserId: actor.userId, reason, body: res.sha ?? null });
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'reopened', actorUserId: actor.userId });
  return { ok: true, sha: res.sha ?? null };
}

// ---- Comments --------------------------------------------------------------------------------------------------------

/**
 * One comment is one history row and one `feature.comment` event for the existing notification dispatch. Nothing here picks
 * recipients or channels, sends a push, or starts a run. The author's own comment is left out by the dispatch's caller.
 */
export async function commentOnFeature(releaseId: number, actor: Pick<Actor, 'userId'>, text: unknown, deps: Pick<EngineDeps, 'raiseComment'>): Promise<Outcome> {
  const body = cleanFeatureComment(text);
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'comment', actorUserId: actor.userId, body });
  await deps.raiseComment(featureCommentEvent({ releaseId: r.id, projectId: r.projectId, authorUserId: actor.userId, text: body }));
  return { ok: true };
}

/** The feature's comments, for the brief of a member task's next round ("Feature comments"). */
export const commentsForTask = async (taskId: number): Promise<{ body: string; createdAt: string }[]> => {
  const r = await releaseOfTask(taskId);
  return r ? releaseComments(r.id) : [];
};

// ---- Staging and QA (plan #554 part 2) -------------------------------------------------------------------------------

const stage = async (e: Omit<FeatureStageEvent, 'kind'>, deps: Pick<EngineDeps, 'raiseStage'>): Promise<void> => {
  await deps.raiseStage({ kind: 'feature.stage', ...e });
};

/**
 * Next from Building with staging on: ask for the one staging slot. Free: the feature PR merges into `staging` now (merge commit)
 * and the feature is Ready for QA (QA required) or On staging. Busy: it waits in the queue ("Staging is busy with feature #3")
 * and goes in, in request order, when the slot frees. The full run before staging is the pipeline's; this does not skip it.
 */
export async function requestStaging(releaseId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown): Promise<Outcome<{ queued?: boolean; sha?: string | null }>> {
  const reason = cleanReason(reasonRaw);
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  const project = await getProject(r.projectId);
  if (!project) return fail('No such project.');
  const fs = await featureSettings(r.projectId);
  if (!fs.useStaging) return fail('This project does not use staging. Next goes straight to prod.');
  if (r.stagingState === 'queued') return fail('This feature already waits for staging.');
  if (r.state !== 'open' || r.stage !== 'building') return fail(r.stagingState === 'on_staging' ? 'This feature is already on staging.' : 'This feature is not building any more.');
  const held = nextHeldBy(await markGone(await listReleaseTasks(r.id)));
  if (held) return fail(held);
  const all = await listReleases(r.projectId);
  const busy = stagingBlocker(all, r.id);
  if (busy || !(await claimStagingSlot(r.id, r.projectId))) {
    await updateRelease(r.id, { stagingState: 'queued', stagingRequestedAt: new Date() });
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', actorUserId: actor.userId, reason, body: busy ?? 'Staging is busy.' });
    await stage({ stage: 'staging_queued', releaseId: r.id, projectId: r.projectId, actorUserId: actor.userId, reason }, deps);
    return { ok: true, queued: true };
  }
  return mergeToStaging((await getRelease(r.id))!, project, actor, deps, reason);
}

async function mergeToStaging(r: Release, project: NonNullable<Awaited<ReturnType<typeof getProject>>>, actor: Actor | null, deps: EngineDeps, reason: string | null): Promise<Outcome<{ queued?: boolean; sha?: string | null }>> {
  const repo = repoOf(project);
  const rules = effectiveRules(await featureSettings(r.projectId));
  const giveUp = async (): Promise<void> => void (await updateRelease(r.id, { stagingState: null, stagingRequestedAt: null }));
  try {
    await deps.git.ensureBranch(repo, STAGING_BRANCH, project.defaultBranch);
    const pr = await deps.git.openPull(repo, r.branch, STAGING_BRANCH, stagingPullTitle(featureRef(project.code, r.number), r.title), `Feature #${r.number} (${r.title}) to staging for testing.${reason ? `\n\nReason: ${reason}` : ''}`);
    const merged = await deps.git.mergePull(repo, pr.number, stagingPullTitle(featureRef(project.code, r.number), r.title), reason ? `Reason: ${reason}` : undefined);
    if (!merged.ok) {
      await giveUp();
      if (merged.conflict) {
        await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', actorUserId: actor?.userId ?? null, body: merged.message });
        return fail(`The feature conflicts with ${STAGING_BRANCH}. Bring ${STAGING_BRANCH} into the feature branch and try again.`, true);
      }
      return fail(`GitHub would not merge the feature into ${STAGING_BRANCH}: ${merged.message}`);
    }
    const next = rules.requireQa ? 'ready_for_qa' : 'on_staging';
    await updateRelease(r.id, { stage: next, stagingState: 'on_staging', stagingMergeSha: merged.sha ?? null, stagingRequestedAt: null, headSha: (await deps.git.headSha(repo, r.branch)) ?? r.headSha });
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'to_staging', actorUserId: actor?.userId ?? null, reason, body: rules.requireQa ? 'Ready for QA.' : null });
    await stage({ stage: next, releaseId: r.id, projectId: r.projectId, actorUserId: actor?.userId ?? null, reason }, deps);
    return { ok: true, sha: merged.sha ?? null };
  } catch (err) {
    await giveUp();
    throw err;
  }
}

/** When the slot is free, the earliest queued feature goes in. Called when the slot frees and by the sweep. */
export async function startNextForStaging(projectId: number, deps: EngineDeps, actor: Actor | null = null): Promise<number | null> {
  const project = await getProject(projectId);
  if (!project) return null;
  for (let guard = 0; guard < 5; guard++) { // a feature that fails to merge gives up its place, the one behind it tries
    const next = nextForStaging(await listReleases(projectId));
    if (!next || !(await claimStagingSlot(next.id, projectId))) return null;
    const res = await mergeToStaging((await getRelease(next.id))!, project, actor, deps, null);
    if (res.ok) {
      await stage({ stage: 'staging_started', releaseId: next.id, projectId, actorUserId: null, reason: null }, deps);
      return next.id;
    }
  }
  return null;
}

/** Takes the feature off `staging` (the swap): an exact revert of its merge commit, or the queue place only if it never got there. */
async function takeOffStaging(r: Release, project: NonNullable<Awaited<ReturnType<typeof getProject>>>, deps: EngineDeps): Promise<Outcome> {
  if (r.stagingState === 'on_staging' && r.stagingMergeSha) {
    const res = await deps.git.revertMerge(repoOf(project), STAGING_BRANCH, r.stagingMergeSha, stagingRevertTitle(r.number));
    if (res.result === 'conflict') return fail(`It can not be taken off ${STAGING_BRANCH} cleanly: ${res.message ?? `something was merged into ${STAGING_BRANCH} after it`}. It stays on staging until the owner decides.`, true);
    if (res.result === 'error') return fail(`GitHub would not take it off ${STAGING_BRANCH}: ${res.message ?? 'unknown error'}`);
  }
  return { ok: true };
}

/** QA approves: prod opens. The slot frees at once (Q14) and the next feature in the queue goes in. */
export async function qaApprove(releaseId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown): Promise<Outcome> {
  const reason = cleanReason(reasonRaw);
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  if (!isRole(actor.member.role) || !can(actor.member.role, 'feature.qa_approve')) return fail('Only QA, a project admin or an owner can approve a feature on staging.');
  const blocked = qaBlocker(effectiveRules(await featureSettings(r.projectId)), r.state, r.stage);
  if (blocked) return fail(blocked);
  await updateRelease(r.id, { stage: 'qa_approved', stagingState: null, qaByUserId: actor.userId, qaAt: new Date() });
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'qa_approved', actorUserId: actor.userId, reason });
  await stage({ stage: 'qa_approved', releaseId: r.id, projectId: r.projectId, actorUserId: actor.userId, reason }, deps);
  await startNextForStaging(r.projectId, deps, actor);
  return { ok: true };
}

/** QA sends it back: the feature is taken off staging and reopens as Building with its tasks; the next queued feature goes in. */
export async function qaSendBack(releaseId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown): Promise<Outcome> {
  const reason = cleanReason(reasonRaw);
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  if (!isRole(actor.member.role) || !can(actor.member.role, 'feature.qa_approve')) return fail('Only QA, a project admin or an owner can send a feature back from staging.');
  const blocked = qaBlocker(effectiveRules(await featureSettings(r.projectId)), r.state, r.stage);
  if (blocked) return fail(blocked);
  const done = await backToBuilding(r, actor, deps, 'qa_sent_back', reason);
  if (!done.ok) return done;
  await stage({ stage: 'qa_sent_back', releaseId: r.id, projectId: r.projectId, actorUserId: actor.userId, reason }, deps);
  return { ok: true };
}

/** Back: one stage down to Building from staging or QA. New tasks may join and the full run starts again; prod never saw it. */
export async function moveBack(releaseId: number, actor: Actor, deps: EngineDeps, reasonRaw?: unknown): Promise<Outcome> {
  const reason = cleanReason(reasonRaw);
  const r = await getRelease(releaseId);
  if (!r) return fail('No such feature.');
  const blocked = backBlocker(r.state, r.stage);
  if (blocked) return fail(blocked);
  return backToBuilding(r, actor, deps, 'moved', reason);
}

async function backToBuilding(r: Release, actor: Actor, deps: EngineDeps, kind: 'moved' | 'qa_sent_back', reason: string | null): Promise<Outcome> {
  const project = await getProject(r.projectId);
  if (!project) return fail('No such project.');
  const off = await takeOffStaging(r, project, deps);
  if (!off.ok) {
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'merge_conflict', actorUserId: actor.userId, body: off.reason });
    return off;
  }
  await updateRelease(r.id, { stage: 'building', stagingState: null, stagingRequestedAt: null, stagingMergeSha: null, qaByUserId: null, qaAt: null });
  await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind, actorUserId: actor.userId, reason, body: kind === 'moved' ? 'Back to Building.' : 'Sent back to Building.' });
  await startNextForStaging(r.projectId, deps, actor);
  return { ok: true };
}

/** After prod: staging catches up with main (prod first, then staging), so a broken staging never stops prod. A conflict is recorded, not fatal. */
async function catchUpStaging(r: Release, deps: EngineDeps): Promise<void> {
  const fs = await featureSettings(r.projectId);
  if (!fs.useStaging) return; // staging off: not maintained, the old "merge main back into staging" step is skipped
  const project = await getProject(r.projectId);
  if (!project) return;
  try {
    const res = await deps.git.mergeBranch(repoOf(project), STAGING_BRANCH, r.targetBranch ?? project.defaultBranch, catchUpMessage(r.targetBranch ?? project.defaultBranch));
    const note = res.result === 'merged' ? `Staging caught up with ${r.targetBranch ?? project.defaultBranch}.` : res.result === 'nothing' ? 'Staging was already up to date.' : `Staging could not catch up: ${res.message ?? 'conflict'}. Fix it by hand.`;
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: note });
  } catch (err) {
    await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', body: `Staging could not catch up: ${(err as Error).message}` });
  }
}
