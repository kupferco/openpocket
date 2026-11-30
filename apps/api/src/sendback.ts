// What "Send back to fix" / "Request changes" sends as instructions. Pure, so
// the rule is tested without a database. A failed task (status "fixing") may be
// sent back without a note; any other task needs one, since nothing tells the
// session what to change. The failure reason itself is added to the brief by
// service.ts (failureBrief), so a note is kept as written.

export interface SendBackTask {
  status: { key: string; reason?: string | null };
  lastNote?: string | null;
}

export const isFailedForSendBack = (t: SendBackTask): boolean => t.status.key === 'fixing';

export function sendBackText(t: SendBackTask, note: unknown): string {
  const n = typeof note === 'string' ? note.trim() : '';
  if (n) return n;
  if (t.status.key === 'paused') return 'Carry on where you left off.';
  if (!isFailedForSendBack(t)) throw new Error('Say what should change: a note is required when the task has not failed.');
  const why = t.status.reason ?? t.lastNote ?? 'something is wrong';
  return `Fix this and push: ${why}. If there are merge conflicts, merge the main branch into this one and resolve them.`;
}
