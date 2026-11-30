import type { Job } from './details.js';
import { isFailed } from './details.js';

// Real progress of a GitHub Actions run, from its jobs and steps only. Nothing
// here guesses: the estimate is the median of what the same steps took in
// recent successful runs, and is absent when there is no such history.

export interface ProgressStep {
  name: string;
  state: 'done' | 'running' | 'failed' | 'skipped' | 'todo';
  seconds: number | null;
  job: string;
  coding: boolean;
}

export interface RunProgress {
  kind: 'coding' | 'checks' | 'preview' | 'prod' | 'deploy';
  run: string; // the run's name
  step: number; // 1-based number of the step now running (or next to run)
  total: number;
  done: number;
  label: string; // the step now running
  // The running step is the coding session: its length can't be known, show a pulsing bar.
  indeterminate: boolean;
  // The session's latest reported step ("edited src/a.ts"), only while coding.
  latest: string | null;
  etaSeconds: number | null;
  steps: ProgressStep[];
  text: string; // "Step 5 of 9: Database, about 3 min left"
  speech: string; // "deploying, step 5 of 9, about 3 minutes left"
  // The run is on one of the owner's machines (OP #528): which, since when, and its live log in OpenPocket.
  machine?: { name: string; jobId: number; status: string; startedAt: string | null; logUrl: string };
}

const CODING_STEP = /claude code/i;
const NOISE = /^(set up job|complete job|post )/i;

export const isCodingStep = (name: string) => CODING_STEP.test(name);

const stateOf = (s: { status: string; conclusion: string | null }): ProgressStep['state'] => {
  if (s.status === 'completed') return s.conclusion === 'skipped' ? 'skipped' : isFailed(s.conclusion) ? 'failed' : 'done';
  return s.status === 'in_progress' ? 'running' : 'todo';
};

// The steps a person would count: GitHub's own bookkeeping steps are left out.
export function mapSteps(jobs: Job[]): ProgressStep[] {
  return jobs.flatMap((j) =>
    j.steps
      .filter((s) => !NOISE.test(s.name.trim()))
      .map((s) => ({ name: s.name, state: stateOf(s), seconds: s.seconds, job: j.name, coding: isCodingStep(s.name) })),
  );
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : Math.round((v[mid - 1]! + v[mid]!) / 2);
}

// Median seconds per "job / step" over recent successful runs. Skipped and
// unfinished steps are not samples.
export function stepMedians(history: Job[][]): Map<string, number> {
  const samples = new Map<string, number[]>();
  for (const jobs of history) {
    for (const j of jobs) {
      for (const s of j.steps) {
        if (NOISE.test(s.name.trim()) || s.status !== 'completed' || s.conclusion !== 'success' || s.seconds === null) continue;
        const key = `${j.name}/${s.name}`;
        samples.set(key, [...(samples.get(key) ?? []), s.seconds]);
      }
    }
  }
  const out = new Map<string, number>();
  for (const [k, v] of samples) out.set(k, median(v)!);
  return out;
}

// Seconds left: per job the medians of its steps still to do (the running step
// minus what it already ran), jobs that run now side by side (longest counts),
// jobs still queued after them. Null when any remaining step has no history.
export function estimateSeconds(jobs: Job[], medians: Map<string, number>, now = Date.now(), startedAt: Record<string, string | null> = {}): number | null {
  if (!medians.size) return null;
  let running = 0;
  let queued = 0;
  let any = false;
  for (const j of jobs) {
    if (j.status === 'completed') continue;
    let left = 0;
    for (const s of j.steps) {
      if (NOISE.test(s.name.trim()) || s.status === 'completed') continue;
      const m = medians.get(`${j.name}/${s.name}`);
      if (m === undefined) return null;
      const began = s.status === 'in_progress' ? startedAt[`${j.name}/${s.name}`] : null;
      const spent = began ? Math.max(0, Math.round((now - Date.parse(began)) / 1000)) : 0;
      left += Math.max(0, m - spent);
    }
    any = true;
    if (j.status === 'in_progress') running = Math.max(running, left);
    else queued += left;
  }
  return any ? running + queued : 0;
}

export function sayDuration(seconds: number, spoken = false): string {
  if (seconds < 45) return spoken ? 'less than a minute' : 'under 1 min';
  const m = Math.max(1, Math.round(seconds / 60));
  return spoken ? `${m} ${m === 1 ? 'minute' : 'minutes'}` : `${m} min`;
}

export interface BuildInput {
  kind: RunProgress['kind'];
  run: string;
  jobs: Job[];
  medians?: Map<string, number>;
  latest?: string | null;
  now?: number;
  startedAt?: Record<string, string | null>;
}

const KIND_WORD: Record<RunProgress['kind'], string> = {
  coding: 'working on it',
  checks: 'running checks',
  preview: 'deploying the preview',
  prod: 'deploying to production',
  deploy: 'deploying',
};

export function buildProgress(input: BuildInput): RunProgress | null {
  const steps = mapSteps(input.jobs);
  if (!steps.length) return null;
  const done = steps.filter((s) => s.state === 'done' || s.state === 'skipped').length;
  const runningIdx = steps.findIndex((s) => s.state === 'running');
  const nextIdx = steps.findIndex((s) => s.state === 'todo');
  const idx = runningIdx >= 0 ? runningIdx : nextIdx >= 0 ? nextIdx : steps.length - 1;
  const cur = steps[idx]!;
  const indeterminate = cur.state === 'running' && cur.coding;
  // While the session codes nothing about the rest is known, so no time is promised.
  const eta = indeterminate || !input.medians ? null : estimateSeconds(input.jobs, input.medians, input.now, input.startedAt);
  const label = cur.name;
  const total = steps.length;
  const step = Math.min(total, idx + 1);
  const latest = indeterminate ? input.latest ?? null : null;
  const left = eta !== null ? `about ${sayDuration(eta)} left` : null;
  const text = [`Step ${step} of ${total}: ${label}`, left].filter(Boolean).join(', ');
  const speech = [KIND_WORD[input.kind], `step ${step} of ${total}`, eta !== null ? `about ${sayDuration(eta, true)} left` : null].filter(Boolean).join(', ');
  return { kind: input.kind, run: input.run, step, total, done, label, indeterminate, latest, etaSeconds: eta, steps, text, speech };
}
