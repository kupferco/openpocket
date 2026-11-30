// Stage-accurate board state (OP #612). After approval the board follows the real stage of the run on the merge commit:
// while the check job (tests) runs the task is Checking; Going live only while the deploy job (and sync-staging) runs;
// Live only when they finish green. Pure over the run's jobs.
export interface JobLite { name: string; status: string; conclusion: string | null }
export type RunStage = 'checking' | 'deploying';

const DEPLOY = /deploy|release|publish|hosting|sync[- ]?staging|promote/i;

/** Is this job the deploy side? The declared job (id or name) wins; else the name says. */
export const isDeployJob = (j: JobLite, declared: string | null): boolean =>
  declared ? j.name.toLowerCase() === declared.toLowerCase() || (DEPLOY.test(j.name) && !/test|check|lint/i.test(j.name)) : DEPLOY.test(j.name) && !/test|check|lint/i.test(j.name);

/** Checking while a non-deploy job is still queued or running and no deploy job has started; otherwise Going live. */
export function runStage(jobs: JobLite[], declaredJob: string | null): RunStage {
  if (!jobs.length) return 'deploying';
  const live = (j: JobLite) => j.status === 'in_progress' || j.status === 'waiting';
  const deploy = jobs.filter((j) => isDeployJob(j, declaredJob));
  if (deploy.some(live) || deploy.some((j) => j.status === 'completed')) return 'deploying';
  const checks = jobs.filter((j) => !isDeployJob(j, declaredJob));
  return checks.some((j) => j.status !== 'completed') ? 'checking' : 'deploying';
}

/** Mark as live: refused while any run on the merge commit is active; a separate override (confirmed) is for a stuck deploy. */
export function markLiveGuard(activeRuns: number, override: boolean): string | null {
  if (activeRuns <= 0 || override) return null;
  return `${activeRuns === 1 ? 'A run is' : `${activeRuns} runs are`} still active on the merge commit, so this is not live yet. Wait for it, or use "Mark as live anyway" if the deploy is truly stuck.`;
}
