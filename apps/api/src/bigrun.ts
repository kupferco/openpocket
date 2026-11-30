// The big-task runner (#446, plan #418 section 2b). One fresh agent session per feature, a commit and a push per feature, and the progress
// per feature written in the PR note so a resumed run continues where it stopped. Pure: the workflow script follows the same rules in shell
// (onboard.ts `bigRunnerScript`); these functions decide the same things for OpenPocket's side (the send-backs and Needs action).

export type StepStatus = 'done' | 'failed' | 'pending';
export interface BigProgress { total: number; steps: { n: number; title: string; status: StepStatus; commit?: string }[] }

const MARK = '<!-- openpocket-big-progress -->';
const LINE = /^- \[( |x|!)\] Step (\d+): (.*?)(?: \(([0-9a-f]{7,40})\))?$/;

// The progress block that lives in the PR note (and in progress.md): one line per step.
export function renderProgress(p: BigProgress): string {
  return [MARK, `## Progress (${p.steps.filter((s) => s.status === 'done').length} of ${p.total} steps)`, ...p.steps.map((s) => `- [${s.status === 'done' ? 'x' : s.status === 'failed' ? '!' : ' '}] Step ${s.n}: ${s.title}${s.commit ? ` (${s.commit})` : ''}`), MARK].join('\n');
}

export function parseProgress(text: string | null | undefined): BigProgress | null {
  if (!text) return null;
  const a = text.indexOf(MARK);
  const b = text.indexOf(MARK, a + MARK.length);
  if (a < 0 || b < 0) return null;
  const steps: BigProgress['steps'] = [];
  for (const l of text.slice(a, b).split('\n')) {
    const m = LINE.exec(l.trim());
    if (m) steps.push({ n: Number(m[2]), title: m[3]!, status: m[1] === 'x' ? 'done' : m[1] === '!' ? 'failed' : 'pending', ...(m[4] ? { commit: m[4] } : {}) });
  }
  return steps.length ? { total: steps.length, steps } : null;
}

// Replaces the block in a PR body, or adds it at the end.
export function withProgress(body: string, p: BigProgress): string {
  const block = renderProgress(p);
  const a = body.indexOf(MARK);
  const b = a >= 0 ? body.indexOf(MARK, a + MARK.length) : -1;
  return a >= 0 && b >= 0 ? body.slice(0, a) + block + body.slice(b + MARK.length) : `${body.trimEnd()}\n\n${block}\n`;
}

export const initialProgress = (steps: { n: number; title: string }[]): BigProgress => ({ total: steps.length, steps: steps.map((s) => ({ ...s, status: 'pending' as const })) });
export const nextStep = (p: BigProgress): number | null => p.steps.find((s) => s.status !== 'done')?.n ?? null;

export const STEP_DONE = /OpenPocket-Step-Done:\s*(\d+)\s*\/\s*(\d+)/g;
export const STEP_FAILED = /OpenPocket-Step-Failed:\s*(\d+)\s*(?:[:-]\s*(.*))?/;

// Fold a run's final answer into the progress: the steps it says are done, and the step it says it stopped on.
export function applyRunAnswer(p: BigProgress, answer: string | null | undefined, commits: Record<number, string> = {}): { progress: BigProgress; failedStep: number | null; failedWhy: string | null } {
  const steps = p.steps.map((s) => ({ ...s }));
  const text = answer ?? '';
  for (const m of text.matchAll(STEP_DONE)) {
    const s = steps.find((x) => x.n === Number(m[1]));
    if (s) { s.status = 'done'; if (commits[s.n]) s.commit = commits[s.n]; }
  }
  const f = STEP_FAILED.exec(text);
  const failedStep = f ? Number(f[1]) : null;
  const fs = failedStep === null ? undefined : steps.find((x) => x.n === failedStep && x.status !== 'done');
  if (fs) fs.status = 'failed';
  return { progress: { total: p.total, steps }, failedStep: fs ? fs.n : null, failedWhy: fs ? (f![2] ?? '').trim() || null : null };
}

export type BigNext =
  | { kind: 'finished' }
  | { kind: 'continue'; fromStep: number; why: 'handover' | 'cap' | 'resume' }
  | { kind: 'send_back'; step: number; attempt: number }
  | { kind: 'needs_owner'; step: number; why: string };

// What happens after a run of a big task. A failing step gets `maxSendBacks` automatic send-backs (counted per step by the caller),
// then it is Needs action naming the step; when the owner continues, the runner starts from that step.
export function afterBigRun(p: BigProgress, run: { failedStep: number | null; failedWhy: string | null; stoppedBy: 'finished' | 'handover' | 'cap' | 'failed' }, sendBacksOfStep: (n: number) => number, maxSendBacks = 2): BigNext {
  const next = nextStep(p);
  if (run.failedStep !== null) {
    const used = sendBacksOfStep(run.failedStep);
    return used < maxSendBacks ? { kind: 'send_back', step: run.failedStep, attempt: used + 1 } : { kind: 'needs_owner', step: run.failedStep, why: run.failedWhy ?? `Step ${run.failedStep} cannot pass its checks.` };
  }
  if (next === null) return { kind: 'finished' };
  if (run.stoppedBy === 'handover' || run.stoppedBy === 'cap') return { kind: 'continue', fromStep: next, why: run.stoppedBy };
  return { kind: 'continue', fromStep: next, why: 'resume' };
}

// Hand over to a fresh session only when the context is getting full, never between features just because one finished.
export const shouldHandOver = (usedContextShare: number): boolean => usedContextShare >= 0.8;
// Stop cleanly at the run cap (setting big_max_minutes, 300 by default), leaving a margin to commit and push.
export const capReached = (elapsedMinutes: number, maxMinutes: number): boolean => elapsedMinutes >= maxMinutes * 0.9;

export const failedStepNote = (step: number, title: string, why: string | null): string => `Stopped at step ${step} (${title}): ${why ?? 'it could not pass its checks'}. Continue to start again from that step.`;
