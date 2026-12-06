// Run limits and loop guards (OP #719, part 4 of plan #701). Pure rules; service.ts reads and acts.
//  - Turn caps and timeouts per kind of task: docs, plan and review 60 turns / 30 min, code 150 / 60, big steps and diagnosis 300 / 120.
//    A stop at the cap is a visible, resumable pause (state Paused), never a failure.
//  - Hard cancel of a coding run: warn, stop, and stop after no progress event; project settings, defaults 15 / 30 / 10 minutes.
//  - Retry loop guard: from the third follow-up round on, warn and offer "Find out what failed". A warning, never a block.
import type { Settings } from './settings.js';
import type { RunLimits } from './stuckrun.js';

export interface RunCaps { turns: number; minutes: number }

export const CAPS = {
  light: { turns: 60, minutes: 30 }, // docs, plan and review
  code: { turns: 150, minutes: 60 },
  big: { turns: 300, minutes: 120 }, // big steps and diagnosis
} as const satisfies Record<string, RunCaps>;

const LIGHT_KINDS = new Set(['planning', 'review']);

// The kind is the task's kind (kind.ts): planning, preview, review, database, workflow, or none known yet.
export function runCaps(t: { taskType?: string | null; kind?: string | null; bigSteps?: number | unknown[] | null }): RunCaps {
  if (t.taskType === 'diagnosis' || bigCount(t.bigSteps) > 0) return CAPS.big;
  if (t.taskType === 'planning' || LIGHT_KINDS.has(t.kind ?? '')) return CAPS.light;
  return CAPS.code;
}

const MIN = 60_000;
const bigCount = (b: number | unknown[] | null | undefined): number => (Array.isArray(b) ? b.length : b ?? 0);

// Warn / stop / quiet limits from the project's settings. A big task may run as long as its own cap (big_max_minutes).
export function projectRunLimits(s: Settings, t: { bigSteps?: number | unknown[] | null; taskType?: string | null }): RunLimits {
  const num = (k: string, d: number) => (typeof s[k] === 'number' ? (s[k] as number) : d);
  const warn = num('run_warn_minutes', 15);
  let stop = Math.max(num('run_stop_minutes', 30), warn);
  if (bigCount(t.bigSteps) > 0) stop = Math.max(stop, num('big_max_minutes', 300));
  else if (t.taskType === 'diagnosis') stop = Math.max(stop, CAPS.big.minutes);
  return { warnMs: warn * MIN, capMs: stop * MIN, quietMs: num('run_quiet_minutes', 10) * MIN };
}

export const LOOP_WARN_ROUND = 3;

// round: the number of the round about to start (1 = the first run, 2 = first follow-up, ...). Counts runs that changed code or not.
export function loopWarning(round: number, sameFailureAgain = false): string | null {
  if (round < LOOP_WARN_ROUND) return null;
  return `This is round ${round}${sameFailureAgain ? ' and the same failure again' : ''}. Another coding round costs more than finding out what failed: try "Find out what failed" first.`;
}
