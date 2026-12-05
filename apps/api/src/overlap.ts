// Warns when another active task on the same project changes some of the same
// files. Only a warning: nothing is blocked. The file lists come from task_files
// (declared and edited files, else the PR's files): see filetrack.ts.
import { overlapsOf } from './filetrack.js';
import { idRef } from './taskref.js';

export interface OtherWork { id: number; files: string[] }

export function overlapNote(mine: string[], others: OtherWork[]): string | null {
  const hits = overlapsOf(mine, others);
  if (!hits.length) return null;
  const ids = hits.map((h) => h.taskId);
  const names = ids.map((i) => idRef(i));
  const who = names.length === 1 ? `${names[0]} is` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are`;
  const all = [...new Set(hits.flatMap((h) => h.shared))];
  return `Touches files that ${who} also changing (${all.slice(0, 2).join(', ')}${all.length > 2 ? ` and ${all.length - 2} more` : ''}).`;
}
