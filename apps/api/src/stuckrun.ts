// Stops a coding run that is no longer making progress, or has run too long.
// Pure judgement here; service.ts reads GitHub and the session's reported steps and acts on it.

export interface RunLimits {
  quietMs: number; // no step reported for this long: stuck
  warnMs: number; // run has been going this long: say so once
  capMs: number; // hard cap: stop whatever it is doing
}

const MIN = 60_000;
// Used until there is enough history to do better.
export const DEFAULT_LIMITS: RunLimits = { quietMs: 30 * MIN, warnMs: 45 * MIN, capMs: 90 * MIN };
const MIN_SAMPLES = 10;

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

// Numbers from real run times (ms of finished coding runs): the hard cap is twice the slowest
// normal run (p95), kept between 45 and 90 minutes. The quiet limit stays at 30 minutes: long
// test or build steps report nothing while they run.
export function limitsFromHistory(durationsMs: number[]): RunLimits {
  const d = durationsMs.filter((x) => x > 0).sort((a, b) => a - b);
  if (d.length < MIN_SAMPLES) return DEFAULT_LIMITS;
  const p95 = percentile(d, 0.95);
  const capMs = Math.min(90 * MIN, Math.max(45 * MIN, 2 * p95));
  const warnMs = Math.min(DEFAULT_LIMITS.warnMs, Math.round(capMs * 0.6));
  return { quietMs: DEFAULT_LIMITS.quietMs, warnMs, capMs };
}

export type RunVerdict =
  | { action: 'ok' }
  | { action: 'warn'; minutes: number }
  | { action: 'stop'; reason: 'quiet' | 'cap'; minutes: number; text: string };

const mins = (ms: number) => Math.round(ms / MIN);

// startedAt: when the run started; lastActivityAt: the newest reported step (null: none yet).
export function judgeRun(p: { startedAt: number; lastActivityAt: number | null; now: number }, limits: RunLimits = DEFAULT_LIMITS): RunVerdict {
  const age = p.now - p.startedAt;
  if (age >= limits.capMs) {
    const m = mins(age);
    return { action: 'stop', reason: 'cap', minutes: m, text: `Stopped: ran for ${m} minutes, the longest a run may take` };
  }
  const quiet = p.now - Math.max(p.startedAt, p.lastActivityAt ?? 0);
  if (quiet >= limits.quietMs) {
    const m = mins(quiet);
    return { action: 'stop', reason: 'quiet', minutes: m, text: `Stopped: no progress for ${m} minutes` };
  }
  if (age >= limits.warnMs) return { action: 'warn', minutes: mins(age) };
  return { action: 'ok' };
}
