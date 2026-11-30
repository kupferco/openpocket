import type { Run } from './github.js';

// OpenPocket stores "a run is active" (tasks.run_active) from dispatch until the
// run's own report arrives at /hooks/run. If that report never comes (the
// hook failed, the run was cancelled or timed out, OpenPocket was down) the flag
// would block the follow-up queue forever. GitHub is the source of truth, so
// the flag is checked against it.

// A just-dispatched follow-up can still see the previous, finished run for a
// moment before its own appears. Don't trust a finished run until then.
export const RUN_GRACE_MS = 45_000;
// No run found at all this long after the flag was set: it will not appear.
export const RUN_MISSING_MS = 10 * 60_000;

export function runIsStale(
  task: { runActive: boolean; updatedAt: string },
  run: Pick<Run, 'status'> | null,
  now: number = Date.now(),
): boolean {
  if (!task.runActive) return false;
  const age = now - new Date(task.updatedAt).getTime();
  if (!run) return age >= RUN_MISSING_MS;
  return run.status === 'completed' && age >= RUN_GRACE_MS;
}

// OP #646: a machine run's link is /run-log?task=n&job=m; the job id is how a report is tied to its run.
export function jobIdFromRunUrl(url: string | null | undefined): number | null {
  const m = /\/run-log\?(?:[^#]*&)?job=(\d+)/.exec(url ?? '');
  return m ? Number(m[1]) : null;
}

// A run report that must not touch the task: a repeat of one already handled (its job is done), or a late one from an
// older run while a newer one is open. Null = handle it. `open` = the task's open machine job, `reported` = the job the report names.
export function ignoreRunReport(
  reportUrl: string,
  open: { jobId: number } | null,
  reported: { jobId: number; status: string } | null,
): string | null {
  const id = jobIdFromRunUrl(reportUrl);
  if (id === null) return open ? 'a machine run is open, this report is from another run' : null;
  if (open && open.jobId !== id) return 'a newer run is open';
  if (reported && reported.status === 'done') return 'this run was already reported';
  return null;
}
