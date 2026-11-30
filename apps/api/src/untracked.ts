// Untracked pull requests (OP #582): open PRs in an onboarded repo that OpenPocket did not open, so their
// description has no `OpenPocket-Task:` line. Pure rules; the GitHub and database parts are in untrackedwire.ts.
import { NAME } from './legacy.js';

const TASK_LINE = new RegExp(`^\\s*${NAME}-Task:\\s*\\d+`, 'mi');

/** True when the PR description carries no OpenPocket-Task line (the old name counts as one). */
export const isUntracked = (body: string | null | undefined): boolean => !TASK_LINE.test(body ?? '');

/** The description with the task line added at the end, once. */
export function withTaskLine(body: string | null | undefined, taskId: number): string {
  const text = (body ?? '').trimEnd();
  if (!isUntracked(text)) return text;
  return `${text}${text ? '\n\n' : ''}OpenPocket-Task: ${taskId}\n`;
}

export { cannotTrack, untrackedChips, type UntrackedRow } from './untrackedrows.js';
import { untrackedChips, type UntrackedRow } from './untrackedrows.js';

export const untrackedLine = (r: UntrackedRow): string => {
  const chips = untrackedChips(r);
  return `PR #${r.number} ${r.title} [untracked] (${r.projectName}, ${r.branch}${r.files != null ? `, ${r.files} file${r.files === 1 ? '' : 's'}` : ''}${chips.length ? `, ${chips.join(', ').toLowerCase()}` : ''}) ${r.url}`;
};

/** The owner's optional comment for Close PR: trimmed, empty means none. */
export const closeComment = (text: unknown): string => (typeof text === 'string' ? text.trim() : '');

/** What Close PR tells the owner. `commentFailed` is only set when a comment was given and GitHub refused it. */
export function closeMessage(number: number, branch: string, comment: string, commentFailed: boolean): string {
  const base = `Closed pull request #${number}. The branch ${branch} is kept.`;
  if (!comment) return base;
  return commentFailed ? `${base} The comment could not be posted on the pull request.` : `${base} Your comment was posted first.`;
}
