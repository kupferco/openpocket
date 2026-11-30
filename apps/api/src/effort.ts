// Effort score (#424): how much work a task is, 0 to 100. Always on. Estimated at plan time from the brief (files, steps, size),
// recorded after the run from what really happened (diff, minutes, tokens) so the estimates can be compared and improved.
// Separate from risk (risk.ts), which is about approvals. Pure.

export type EffortLevel = 'low' | 'medium' | 'high';
export interface EffortEstimate { score: number; level: EffortLevel; files: string[]; steps: number; reasons: string[] }
export interface EffortActual { score: number; level: EffortLevel; files: number; lines: number; minutes: number; tokens: number }

export const levelOf = (score: number): EffortLevel => (score <= 35 ? 'low' : score <= 65 ? 'medium' : 'high');
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

// Path-like tokens: something/with/slashes.ext or a known folder. Kept in order, no duplicates.
const PATH = /(?:^|[\s`'"(\[])((?:[\w.-]+\/)+[\w.-]*[\w-](?:\.[A-Za-z0-9]{1,6})?)(?=$|[\s`'")\],;:.])/g;
export function extractPaths(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PATH)) {
    const p = m[1]!.replace(/\/$/, '');
    if (/^https?:/.test(p) || p.split('/').length < 2) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

export function countSteps(text: string): number {
  return text.split('\n').filter((l) => /^\s*(?:\d+[.)]|[-*])\s+\S/.test(l)).length;
}

export function estimateEffort(item: { title: string; brief: string }): EffortEstimate {
  const text = `${item.title}\n${item.brief}`;
  const files = extractPaths(text);
  const steps = countSteps(item.brief);
  const words = text.split(/\s+/).filter(Boolean).length;
  const score = clamp(files.length * 9 + steps * 6 + Math.min(40, words / 12));
  const reasons = [`${files.length} file${files.length === 1 ? '' : 's'} named`, `${steps} step${steps === 1 ? '' : 's'}`, `${words} words`];
  return { score, level: levelOf(score), files, steps, reasons };
}

// The measured effort of a finished run. Tokens count in thousands, minutes of run time as they are.
export function actualEffort(x: { files: number; lines: number; minutes: number; tokens: number }): EffortActual {
  const score = clamp(x.files * 4 + x.lines / 25 + x.minutes * 1.2 + x.tokens / 20000);
  return { ...x, score, level: levelOf(score) };
}

export const effortText = (e: { score: number; level: EffortLevel }): string => `${e.level} effort (${e.score}/100)`;

// What a finished run measures (#446): the PR's changed files and lines, the run's wall-clock minutes and the tokens used.
// Null when nothing was measured (no run time and no tokens, no diff): nothing is recorded then.
export function measureRun(x: { files?: number | null; lines?: number | null; startedAt?: Date | null; endedAt?: Date | null; tokens?: number | null; minutes?: number | null }): EffortActual | null {
  const minutes = x.minutes != null ? Math.max(0, Math.round(x.minutes)) : x.startedAt && x.endedAt ? Math.max(0, Math.round((x.endedAt.getTime() - x.startedAt.getTime()) / 60000)) : 0;
  const files = Math.max(0, x.files ?? 0); const lines = Math.max(0, x.lines ?? 0); const tokens = Math.max(0, x.tokens ?? 0);
  if (!files && !lines && !minutes && !tokens) return null;
  return actualEffort({ files, lines, minutes, tokens });
}

// A task that ran several rounds adds them up: the score is of the whole task, not the last round.
export function addEffort(prev: Pick<EffortActual, 'files' | 'lines' | 'minutes' | 'tokens'> | null, now: EffortActual): EffortActual {
  return prev ? actualEffort({ files: now.files, lines: now.lines, minutes: prev.minutes + now.minutes, tokens: prev.tokens + now.tokens }) : now;
}
