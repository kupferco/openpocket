import { idRef } from './taskref.js';
import { holdsFiles, effectiveFiles, cleanPaths, workingOn } from './filetrack.js';
import { overlapsOf, type Overlap } from './conflictengine.js';
import { overlapNote } from './overlap.js';
import { isRunning, overlapTiming } from './filemeasure.js';
import { listTasks, updateTask, type Task } from './repos/tasks.js';
import { listTaskFiles, syncPrFiles, trackedFiles } from './repos/taskfiles.js';
import { recordOverlap, reportedTaskIds } from './repos/filemeasures.js';

// Connects the file tracking rules to the tasks. Warn only: the note is written on the task, nothing waits or stops.

// Other open tasks of the project and the files they hold.
async function others(task: Task): Promise<{ list: Task[]; files: Map<number, string[]> }> {
  const list = (await listTasks({ projectId: task.projectId, activeOnly: true, limit: 200 })).filter((o) => o.id !== task.id && holdsFiles(o));
  return { list, files: await trackedFiles(list.map((o) => o.id)) };
}

// The heads-up for one task: other open tasks of the project that share files with it.
// `prPaths` are the PR's files when just read; used only when the task reported nothing (null: the stored round files).
export async function overlapFor(task: Task, prPaths: string[] | null): Promise<string | null> {
  if (!holdsFiles(task)) return null;
  if (prPaths) await syncPrFiles(task.id, cleanPaths(prPaths).paths).catch((err) => console.warn('pr files not stored', err));
  const mine = prPaths ? effectiveFiles(await listTaskFiles(task.id), prPaths).paths : ((await trackedFiles([task.id])).get(task.id) ?? []);
  if (!mine.length) return null;
  const o = await others(task);
  return overlapNote(mine, o.list.map((t) => ({ id: t.id, files: o.files.get(t.id) ?? [] })));
}

export async function refreshOverlapNote(task: Task, prPaths: string[] | null): Promise<void> {
  if (!holdsFiles(task)) {
    if (task.overlap || task.overlapWith?.length) await updateTask(task.id, { overlap: null, overlapWith: [] });
    return;
  }
  const mine = prPaths ? effectiveFiles(await listTaskFiles(task.id), prPaths).paths : ((await trackedFiles([task.id])).get(task.id) ?? []);
  const o = mine.length ? await others(task) : { list: [] as Task[], files: new Map<number, string[]>() };
  const tracked = o.list.map((t) => ({ id: t.id, files: o.files.get(t.id) ?? [] }));
  const hits = overlapsOf(mine, tracked);
  const note = hits.length ? overlapNote(mine, tracked) : null;
  const ids = hits.map((h) => h.taskId);
  if (note !== (task.overlap ?? null) || ids.join() !== (task.overlapWith ?? []).join()) await updateTask(task.id, { overlap: note, overlapWith: ids });
  // The first time a pair shares files it is recorded, early when both are still running and both reported (measurement only).
  if (hits.length) {
    const reported = await reportedTaskIds([task.id, ...ids]);
    for (const h of hits) {
      const other = o.list.find((t) => t.id === h.taskId)!;
      const timing = overlapTiming({ bothReported: reported.has(task.id) && reported.has(other.id), bothRunning: isRunning(task) && isRunning(other) });
      await recordOverlap(task.projectId, task.id, other.id, timing, h.shared).catch((err) => console.warn('overlap record failed', err));
    }
  }
}

// After a report: every open task of the project may have a new heads-up, while both are still running.
export async function refreshProjectOverlaps(projectId: number): Promise<void> {
  const open = (await listTasks({ projectId, activeOnly: true, limit: 200 })).filter(holdsFiles);
  for (const t of open) await refreshOverlapNote(t, null);
}

export interface TaskFileView {
  from: 'reported' | 'pr' | 'none';
  files: { path: string; source: 'declared' | 'edit' | 'pr'; declaredFirst: boolean; at: string | null }[];
  workingOn: string;
  overlaps: Overlap[];
}

// What the card and the status tools show: the declared and edited files, where the list comes from, and which
// other open tasks share files with it (by task number).
export async function fileView(task: Task): Promise<TaskFileView> {
  const rows = await listTaskFiles(task.id);
  const reported = rows.filter((r) => r.source !== 'pr');
  const mine = (await trackedFiles([task.id])).get(task.id) ?? [];
  const eff = effectiveFiles(rows, mine);
  let overlaps: Overlap[] = [];
  if (holdsFiles(task) && mine.length) {
    const o = await others(task);
    overlaps = overlapsOf(mine, o.list.map((t) => ({ id: t.id, files: o.files.get(t.id) ?? [] })));
  }
  const files = reported.length
    ? reported.map((r) => ({ path: r.path, source: r.source, declaredFirst: r.source === 'edit' && !!r.declaredAt, at: r.firstSeenAt }))
    : mine.map((p) => ({ path: p, source: 'pr' as const, declaredFirst: false, at: null }));
  return { from: eff.from === 'none' && mine.length ? 'pr' : eff.from, files, workingOn: workingOn(mine), overlaps };
}

// The words for task_status (short) and task_details (every file).
export function fileLines(v: TaskFileView, full: boolean): string[] {
  const out: string[] = [];
  if (v.files.length) {
    const src = v.from === 'reported' ? '' : ' (from the pull request, not reported by the session)';
    if (full) {
      const tag = (f: TaskFileView['files'][number]) => f.source === 'edit' ? (f.declaredFirst ? 'declared, edited' : 'edited, not declared first') : f.source === 'declared' ? 'declared' : 'on the PR';
      out.push(`Files${src}:\n${v.files.map((f) => `- ${f.path} (${tag(f)}${f.at ? `, ${f.at}` : ''})`).join('\n')}`);
    } else out.push(`Working on${src}: ${v.workingOn}`);
  }
  if (v.overlaps.length) out.push(`Overlaps: ${v.overlaps.map((o) => `${idRef(o.taskId)} (${o.shared.slice(0, full ? 50 : 3).join(', ')}${!full && o.shared.length > 3 ? ` and ${o.shared.length - 3} more` : ''})`).join('; ')}.`);
  return out;
}
