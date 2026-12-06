// OP #718 (plan 701, Q4): plan answers are held in the database and committed once, when the owner taps "Done answering"
// or after this many quiet minutes. Pure rules; the doing is in service.ts.
export const PLAN_QUIET_MS = 10 * 60_000;

/** Quiet for 10 minutes since the newest held answer: commit it. */
export function planAnswersDue(lastAnswerAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - lastAnswerAt.getTime() >= PLAN_QUIET_MS;
}

/** One commit message for a batch, e.g. "Answer Q1, Q3 in the plan". */
export function planAnswersMessage(taskId: number, ids: string[]): string {
  const list = ids.map((i) => i.toUpperCase()).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(', ');
  return `OpenPocket #${taskId}: Answer ${list} in the plan`;
}
