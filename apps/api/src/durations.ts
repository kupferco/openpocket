// Learned stage durations (OP #612). Per project, the typical time of each stage from its real run history (median of the
// recent runs). A stage that has run longer than about twice that triggers an immediate live read of GitHub. The fixed
// deadlines (settings) stay as upper bounds and as the default for projects without enough history. Pure.
import { LEGACY_WORKFLOW_FILE } from './legacy.js';

export const STAGES = ['checks', 'preview', 'deploy', 'staging', 'merge'] as const;
export type Stage = (typeof STAGES)[number];

export const MIN_SAMPLES = 5;
export const KEEP_SAMPLES = 20;
export const OVERRUN_FACTOR = 2;
/** Never read live sooner than this, however fast the project usually is. */
export const FLOOR_MS = 2 * 60_000;

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/** Typical seconds from the newest samples (newest first), or null with too little history. */
export function typicalSeconds(samplesNewestFirst: number[]): number | null {
  const recent = samplesNewestFirst.slice(0, KEEP_SAMPLES);
  return recent.length >= MIN_SAMPLES ? median(recent) : null;
}

/** When to read GitHub live: twice the typical time (never under the floor), never past the fixed upper bound. */
export function readAfterMs(typical: number | null, upperBoundMinutes: number): number {
  const bound = upperBoundMinutes * 60_000;
  if (typical === null) return bound;
  return Math.min(bound, Math.max(FLOOR_MS, typical * 1000 * OVERRUN_FACTOR));
}

export const overran = (elapsedMs: number, typical: number | null, upperBoundMinutes: number): boolean => elapsedMs > readAfterMs(typical, upperBoundMinutes);

export interface RunSeen { branch: string; defaultBranch: string; stagingBranch?: string; path: string; name: string; event: string; startedAt: string; endedAt: string; conclusion: string | null; prodWorkflow?: string | null; stagingWorkflow?: string | null }

/** Which stage a finished run measures; null = not a stage we time (failed and cancelled runs are not typical). */
export function stageOfFinishedRun(r: RunSeen): { stage: Stage; seconds: number } | null {
  if (r.conclusion !== 'success') return null;
  const secs = Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000);
  if (!Number.isFinite(secs) || secs <= 0) return null;
  const file = r.path.split('/').pop()?.split('@')[0] ?? '';
  if (file === 'openpocket.yml' || file === LEGACY_WORKFLOW_FILE) return null;
  if (r.branch === r.defaultBranch) return file === r.prodWorkflow || (!r.prodWorkflow && /deploy/i.test(file)) ? { stage: 'deploy', seconds: secs } : null;
  if (r.branch === (r.stagingBranch ?? 'staging')) return { stage: 'staging', seconds: secs };
  if (r.event === 'pull_request' || r.event === 'push') return { stage: /preview/i.test(file) || /preview/i.test(r.name) ? 'preview' : 'checks', seconds: secs };
  return null;
}

/** Which stage an in-flight task is in, and since when it has been there (for the overrun test). */
export function inFlightStage(t: { state: string; prodState?: string | null; checks?: string | null; previewDeploy?: string | null; phase?: string | null }): Stage | null {
  if (t.state === 'merged' && (t.prodState === 'deploying' || t.prodState === 'checking')) return 'deploy';
  if (t.state === 'prod_queued') return 'merge';
  if (t.state === 'on_staging' && (t.checks === 'running' || t.previewDeploy === 'running')) return 'staging';
  if (t.state === 'pr_open') return t.phase === 'preview' || t.previewDeploy === 'running' ? 'preview' : t.checks === 'running' ? 'checks' : null;
  return null;
}

export const STAGE_DEADLINE_KEY: Record<Stage, string> = {
  checks: 'deadline_checks', preview: 'deadline_preview', deploy: 'deadline_prod_deploy_report', staging: 'deadline_staging', merge: 'deadline_merging',
};
