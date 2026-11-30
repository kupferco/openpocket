// Owner comments on a task (notes, no run). Pure helpers; storage is repos/comments.ts.
import type { TaskComment } from './repos/comments.js';

export const MAX_COMMENT = 4000;

export function cleanComment(raw: unknown): string {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (!t) throw new Error('A comment needs some text.');
  if (t.length > MAX_COMMENT) throw new Error(`A comment can be at most ${MAX_COMMENT} characters.`);
  return t;
}

// The "Owner comments" section of a run's brief; empty when there are none.
export function commentsBrief(comments: Pick<TaskComment, 'text' | 'createdAt'>[]): string {
  if (!comments.length) return '';
  const items = comments.map((c) => `- (${c.createdAt.slice(0, 10)}) ${c.text.replace(/\n/g, '\n  ')}`);
  return `## Owner comments\n\nNotes the owner wrote on this task. Take them into account; they are not new instructions to start other work.\n\n${items.join('\n')}`;
}

// One line each, for task_status / task_details.
export function commentsText(comments: Pick<TaskComment, 'id' | 'text' | 'author' | 'createdAt'>[]): string {
  if (!comments.length) return '';
  return `Owner comments:\n${comments.map((c) => `- #${c.id} (${c.createdAt.slice(0, 10)}, ${c.author}): ${c.text}`).join('\n')}`;
}
