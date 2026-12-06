// The Actions ledger (OP #716, part 1 of plan #701). Pure rules: what one job of a run billed, which task and
// feature it belongs to, and why the run happened. GitHub rounds each job up to a whole minute, so the ledger
// keeps jobs, not runs: a 10-second gitleaks job shows as the full minute it bills.
import { taskFromTitle } from './actionsbilling.js';
import { LEGACY_WORKFLOW_FILE } from './legacy.js';

export const RUN_REASONS = ['task_run', 'plan_answer', 'merge_main', 'recheck', 'pr_push', 'feature_push', 'main_push', 'deploy', 'preview_cleanup', 'nightly', 'manual', 'rerun', 'other'] as const;
export type RunReason = (typeof RUN_REASONS)[number];

export interface LedgerRun {
  path?: string | null; name?: string | null; title?: string | null; event?: string | null;
  branch?: string | null; attempt?: number | null; defaultBranch?: string | null;
}

// Billable minutes of one job: its wall time rounded up to a whole minute (GitHub's rule); 0 for a job that never ran.
export function jobMinutes(startedAt: string | null | undefined, completedAt: string | null | undefined): number {
  if (!startedAt || !completedAt) return 0;
  const ms = Date.parse(completedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.max(1, Math.ceil(ms / 60000));
}

// The feature number from a feature branch `release/<n>-slug` (the feature's own number, i.e. releases.id).
export function releaseFromBranch(branch: string | null | undefined): number | null {
  const m = /^release\/(\d+)(?:-|$)/.exec(branch ?? '');
  return m ? Number(m[1]) : null;
}

// Why this run happened, from the workflow, trigger, branch and the commit/PR title. First match wins.
export function whyRun(r: LedgerRun): RunReason {
  const file = (r.path ?? '').split('/').pop()?.toLowerCase() ?? '';
  const title = (r.title ?? '').toLowerCase();
  const wf = `${file} ${(r.name ?? '').toLowerCase()}`;
  if (file === 'openpocket.yml' || file === LEGACY_WORKFLOW_FILE) return 'task_run';
  if (/nightly/.test(wf) || r.event === 'schedule') return 'nightly';
  if (/preview-cleanup|cleanup/.test(wf)) return 'preview_cleanup';
  if ((r.attempt ?? 1) > 1) return 'rerun';
  if (/\banswer q\d+|plan answer/.test(title)) return 'plan_answer';
  if (/merge (main|release|branch)|merge .* into/.test(title)) return 'merge_main';
  if (/re-?run checks?/.test(title)) return 'recheck';
  if (/deploy|release|publish/.test(wf) && r.event === 'push' && r.branch === (r.defaultBranch ?? 'main')) return 'deploy';
  if (r.event === 'workflow_dispatch') return 'manual';
  if (r.event === 'push' && r.branch === (r.defaultBranch ?? 'main')) return 'main_push';
  if (releaseFromBranch(r.branch) != null) return 'feature_push';
  if (r.event === 'pull_request' || r.event === 'push') return 'pr_push';
  return 'other';
}

export interface LedgerJob {
  jobId: number; runId: number; projectId: number; workflow: string; jobName: string; event: string | null;
  branch: string | null; prNumber: number | null; taskId: number | null; releaseId: number | null;
  startedAt: string | null; finishedAt: string | null; conclusion: string | null; minutes: number; runner: string | null; why: RunReason;
}

export interface RawJob { id: number; name: string; conclusion: string | null; started_at: string | null; completed_at: string | null; labels?: string[] }

// Rows for one run's jobs. The task comes from the run title (`OpenPocket #n:`), else from the branch's own number.
export function ledgerJobs(run: LedgerRun & { id: number; projectId: number; prNumber?: number | null }, jobs: RawJob[]): LedgerJob[] {
  const why = whyRun(run);
  const taskId = taskFromTitle(run.title) ?? taskFromBranch(run.branch);
  return jobs.filter((j) => j.started_at).map((j) => ({
    jobId: j.id, runId: run.id, projectId: run.projectId, workflow: (run.path ?? '').split('/').pop() || (run.name ?? ''), jobName: j.name,
    event: run.event ?? null, branch: run.branch ?? null, prNumber: run.prNumber ?? null, taskId, releaseId: releaseFromBranch(run.branch),
    startedAt: j.started_at, finishedAt: j.completed_at, conclusion: j.conclusion, minutes: jobMinutes(j.started_at, j.completed_at),
    runner: runnerOs(j.labels), why,
  }));
}

// Task branches are `feat/<slug>`; the number is only in the title, so a branch alone gives nothing (null on purpose).
function taskFromBranch(_branch: string | null | undefined): number | null { return null; }

export function runnerOs(labels: string[] | undefined): string | null {
  const l = (labels ?? []).join(' ').toLowerCase();
  if (l.includes('windows')) return 'windows';
  if (l.includes('macos')) return 'macos';
  if (l.includes('ubuntu') || l.includes('linux')) return 'ubuntu';
  return null;
}

// Minutes that bought nothing a person looks at: cancelled or failed jobs.
export const isWasted = (conclusion: string | null): boolean => conclusion === 'cancelled' || conclusion === 'failure' || conclusion === 'timed_out';
