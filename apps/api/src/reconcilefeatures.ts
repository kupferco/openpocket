import { idRef } from './taskref.js';
// OP #695 (part E of OP #655): features and their tasks follow GitHub. Reads pull requests and the production run, writes through
// the same tables the engine uses, never merges, reverts or deploys. Idempotent: a second pass finds nothing to change.
import { config } from './config.js';
import * as github from './github.js';
import { pickRun, latestStart } from './proddeploy.js';
import { CORRECTED, featureReconcile, runFact, type FeatureFix, type FeatureRunFact } from './reconcile.js';
import { listProjects, type Project } from './repos/projects.js';
import { addReleaseEvent, getRelease, getReleaseTask, listReleaseEvents, listReleaseTasks, listReleases, mergedTasksInOpenFeatures, setReleaseTaskState, updateRelease, type Release } from './repos/releases.js';
import { getProject } from './repos/projects.js';
import { getTask, updateTask } from './repos/tasks.js';
import { wronglyMergedIntoFeature } from './taskrules.js';
import { realDeps } from './releasewire.js';

const repoOf = (p: Project): github.Repo => ({ owner: p.repoOwner, name: p.repoName });

/** The production run for a merge commit: the run of that commit on the production branch, else the newest later run that contains it. */
async function prodRunFact(project: Project, sha: string): Promise<{ fact: FeatureRunFact; url: string | null }> {
  const repo = repoOf(project);
  const runs = await github.prodRuns(repo, project.defaultBranch, sha, project.contract?.prodWorkflow ?? undefined);
  const own = pickRun(runs, sha, new Set(), null, true);
  if (own && !(own.status === 'completed' && own.conclusion === 'cancelled')) return { fact: runFact(own), url: own.url };
  const later = runs.filter((x) => x.headSha !== sha).sort((a, b) => Date.parse(latestStart(b)) - Date.parse(latestStart(a))).slice(0, 5);
  for (const x of later) {
    if (await github.contains(repo, sha, x.headSha).catch(() => false)) return { fact: runFact(x), url: x.url };
  }
  return { fact: runFact(own), url: own?.url ?? null };
}

async function apply(r: Release, fix: FeatureFix): Promise<void> {
  const event = (kind: 'task_approved' | 'live' | 'moved', body: string, taskId?: number) => addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind, taskId: taskId ?? null, body });
  switch (fix.kind) {
    case 'task_in_feature':
      await setReleaseTaskState(fix.taskId, 'in_feature', fix.sha);
      await event('task_approved', fix.line, fix.taskId);
      return;
    case 'going_out':
      await updateRelease(r.id, { state: 'going_out', goingOutAt: new Date(), prodState: 'deploying', prNumber: fix.prNumber, mergeSha: fix.sha, deploySha: fix.sha });
      await event('moved', fix.line);
      return;
    case 'failed':
      await updateRelease(r.id, { state: 'open', goingOutAt: null, prodState: 'failed', prNumber: fix.prNumber, mergeSha: fix.sha, deploySha: fix.sha });
      await event('moved', fix.line);
      return;
    case 'live': {
      await updateRelease(r.id, { state: 'live', stage: 'live', prodState: 'live', prNumber: fix.prNumber, mergeSha: fix.sha, deploySha: fix.sha, goingOutAt: null });
      await event('live', fix.line);
      const deps = await realDeps();
      for (const rt of await listReleaseTasks(r.id)) {
        const t = rt.state === 'in_feature' ? await getTask(rt.taskId) : null;
        if (t && deps.taskLive) await deps.taskLive(t, r, fix.sha);
      }
      return;
    }
    case 'contained': {
      await updateRelease(r.id, { state: 'live', stage: 'live', prodState: 'live', goingOutAt: null, deploySha: r.deploySha ?? fix.sha });
      await event('live', fix.line);
      const deps = await realDeps();
      for (const rt of await listReleaseTasks(r.id)) {
        const t = rt.state === 'in_feature' ? await getTask(rt.taskId) : null;
        if (t && deps.taskLive) await deps.taskLive(t, r, fix.sha);
      }
      return;
    }
    case 'note': {
      // Said once per sentence: the last correction already says it.
      const last = (await listReleaseEvents(r.id)).filter((e) => e.body?.startsWith(CORRECTED)).pop();
      if (last?.body !== fix.line) await event('moved', fix.line);
      return;
    }
  }
}

async function reconcileFeature(project: Project, r: Release): Promise<number> {
  const repo = repoOf(project);
  const target = r.targetBranch ?? project.defaultBranch;
  const rts = await listReleaseTasks(r.id);
  if (!rts.length) return 0;
  const tasks: Parameters<typeof featureReconcile>[0]['tasks'] = [];
  for (const rt of rts) {
    const t = await getTask(rt.taskId);
    let merged: { prNumber: number; sha: string | null } | null = null;
    if (t && rt.state === 'waiting') {
      const pulls = await github.pullsFromBranch(repo, t.branch);
      const hit = pulls?.find((p) => p.merged && p.base === r.branch);
      if (hit) merged = { prNumber: hit.number, sha: hit.mergeSha };
    }
    tasks.push({ taskId: rt.taskId, ref: t?.ref ?? idRef(rt.taskId), state: rt.state, mergedIntoFeature: merged });
  }
  // A release pull request merged before the feature was last reopened (a whole-feature revert) is history, not the result.
  const events = await listReleaseEvents(r.id);
  const reopened = events.filter((e) => e.kind === 'reopened').pop()?.createdAt ?? null;
  const pulls = await github.pullsFromBranch(repo, r.branch);
  const pr = pulls?.filter((p) => p.base === target && (!p.merged || !reopened || Date.parse(p.mergedAt!) > Date.parse(reopened))).sort((a, b) => Number(b.merged) - Number(a.merged) || b.number - a.number)[0] ?? null;
  let run: { fact: FeatureRunFact; url: string | null } = { fact: 'none', url: null };
  if (pr?.merged && pr.mergeSha) run = await prodRunFact(project, pr.mergeSha);
  // Only worth two reads when nothing merged the release pull request and every task is in: the branch may still be in main some other way.
  let branchInMain: { mainSha: string } | null = null;
  if (!pr?.merged && tasks.length && tasks.every((t) => t.state === 'in_feature' || t.mergedIntoFeature)) {
    const [branchSha, mainSha] = await Promise.all([github.headSha(repo, r.branch), github.headSha(repo, target)]);
    if (branchSha && mainSha && await github.contains(repo, branchSha, mainSha).catch(() => false)) branchInMain = { mainSha };
  }
  const fixes = featureReconcile({
    number: r.number, state: r.state, prodState: r.prodState, deploySha: r.deploySha, tasks,
    releasePr: pr ? { number: pr.number, merged: pr.merged, mergeSha: pr.mergeSha } : null, run: run.fact, runUrl: run.url, branchInMain,
  });
  for (const fix of fixes) await apply(r, fix);
  return fixes.length;
}

/** Every project, every open or going-out feature. A failed GitHub read leaves the record as it is. Returns how many records were corrected. */
export async function reconcileFeatures(only?: number[]): Promise<number> {
  if (config.isPreview || config.environment !== 'production') return 0;
  let changed = 0;
  for (const project of await listProjects()) {
    for (const r of await listReleases(project.id)) {
      if (r.state !== 'open' && r.state !== 'going_out') continue;
      if (only && !only.includes(r.id)) continue;
      try { changed += await reconcileFeature(project, r); } catch (err) { console.error(`reconcile: feature ${r.id} could not be checked`, err); }
    }
  }
  return changed;
}

/**
 * OP #730: Live means merged into the default branch and deployed. A task whose pull request merged only into its feature's release
 * branch was once recorded as merged (and Live). It goes back to "In feature": the state of its open pull request, no deploy, and its
 * place in the feature is merged. Reads GitHub for the few candidates; idempotent, a failed read changes nothing.
 */
export async function healFeatureMergedTasks(): Promise<number[]> {
  if (config.isPreview || config.environment !== 'production') return [];
  const fixed: number[] = [];
  for (const c of await mergedTasksInOpenFeatures()) {
    try {
      const t = await getTask(c.taskId); const r = await getRelease(c.releaseId);
      const project = t ? await getProject(t.projectId) : null;
      if (!t || !r || !project) continue;
      const pulls = await github.pullsFromBranch(repoOf(project), t.branch);
      if (!pulls || !wronglyMergedIntoFeature(t, r, pulls, project.defaultBranch, r.branch)) continue;
      const hit = pulls.find((p) => p.merged && p.base === r.branch)!;
      await updateTask(t.id, {
        state: 'pr_open', prodState: null, prodStateAt: null, prodQueuedAt: null, prodRunUrl: null, deploySha: null, prodMergeSha: null, prNumber: hit.number, prUrl: hit.url,
        lastNote: `Merged into feature #${r.number}, not into ${project.defaultBranch}: it is In feature, and goes live when the feature does.`,
      });
      const rt = await getReleaseTask(t.id);
      if (rt && rt.state !== 'in_feature') await setReleaseTaskState(t.id, 'in_feature', hit.mergeSha);
      await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'moved', taskId: t.id, body: `${t.ref} was shown as Live but is only merged into this feature. Corrected.` });
      fixed.push(t.id);
    } catch (err) { console.error(`merged-into-feature check of task ${c.taskId} failed`, err); }
  }
  return fixed;
}
