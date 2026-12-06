// Measuring live file tracking (OP #635, part 2 of plan #614). Pure rules only: no database.
// Overlaps are recorded when they first appear ("early": both tasks still running and both reported their
// files; "late": found only on the PR or after a run ended), then compared with the merge conflicts that were
// recorded anyway and with how well sessions declare files before editing. Measurement only: nothing waits.
import { pathsOverlap } from './conflictengine.js';

export type OverlapTiming = 'early' | 'late';

export function overlapTiming(i: { bothReported: boolean; bothRunning: boolean }): OverlapTiming {
  return i.bothReported && i.bothRunning ? 'early' : 'late';
}

// A task is running while a coding session works on it (queued or working).
export function isRunning(t: { state: string; runActive?: boolean | null }): boolean {
  return t.state === 'queued' || t.state === 'working' || !!t.runActive;
}

export interface OverlapRecord { taskId: number; otherId: number; timing: OverlapTiming; paths: string[]; finished: boolean }
export interface ConflictRecord { taskId: number; files: string[] }
export interface DeclarationCounts {
  tasks: number;          // tasks that ran with a pull request in the period
  neverReported: number;  // of those, tasks whose session reported no files at all
  edited: number;         // files reported as edited
  declaredFirst: number;  // of those, declared before the first edit
}

export interface FileMeasures {
  overlaps: number;
  early: number;
  late: number;
  withConflict: number;    // overlaps where a merge conflict on one of the shared files still happened
  avoided: number;         // early overlaps of finished tasks with no conflict on the shared files
  conflicts: number;       // all conflict rounds read
  conflictsMissed: number; // conflicts on files the task never declared or edited (tasks that reported files)
  declaredShare: number | null;   // 0..1, null without edits
  neverReportedShare: number | null;
  tasks: number;
}

const touches = (a: string[], b: string[]) => a.some((x) => b.some((y) => pathsOverlap(x, y)));

// `reported` is what each task's session reported (declared or edited), by task id.
export function measureOverlaps(overlaps: OverlapRecord[], conflicts: ConflictRecord[], reported: Map<number, string[]>, decl: DeclarationCounts): FileMeasures {
  const conflictsOf = (id: number) => conflicts.filter((c) => c.taskId === id);
  let withConflict = 0;
  let avoided = 0;
  for (const o of overlaps) {
    const hit = [...conflictsOf(o.taskId), ...conflictsOf(o.otherId)].some((c) => touches(c.files, o.paths));
    if (hit) withConflict++;
    else if (o.timing === 'early' && o.finished) avoided++;
  }
  const missed = conflicts.filter((c) => {
    const mine = reported.get(c.taskId) ?? [];
    return mine.length > 0 && !touches(c.files, mine);
  }).length;
  const early = overlaps.filter((o) => o.timing === 'early').length;
  return {
    overlaps: overlaps.length,
    early,
    late: overlaps.length - early,
    withConflict,
    avoided,
    conflicts: conflicts.length,
    conflictsMissed: missed,
    declaredShare: decl.edited > 0 ? decl.declaredFirst / decl.edited : null,
    neverReportedShare: decl.tasks > 0 ? decl.neverReported / decl.tasks : null,
    tasks: decl.tasks,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// The lines for History: what was seen, what it came to, how well sessions report.
export function measureLines(m: FileMeasures): string[] {
  if (!m.overlaps && !m.conflicts && m.declaredShare === null && m.neverReportedShare === null) return ['No file tracking recorded yet.'];
  const out: string[] = [];
  if (m.overlaps) {
    out.push(`${plural(m.overlaps, 'overlap', 'overlaps')} between running tasks: ${m.early} early (both still running), ${m.late} late (found on the pull request).`);
    out.push(`${plural(m.avoided, 'conflict', 'conflicts')} probably avoided, ${plural(m.withConflict, 'overlap', 'overlaps')} still ended in a merge conflict.`);
  } else out.push('No overlaps between running tasks recorded yet.');
  if (m.conflictsMissed) out.push(`${plural(m.conflictsMissed, 'conflict', 'conflicts')} on files the task never reported.`);
  const rep: string[] = [];
  if (m.declaredShare !== null) rep.push(`${pct(m.declaredShare)} of edited files were declared first`);
  if (m.neverReportedShare !== null) rep.push(`${pct(m.neverReportedShare)} of tasks never reported files`);
  if (rep.length) out.push(`${rep.join(', ')}.`);
  return out;
}

// The card's line while the list is shown: where it comes from and how many files.
export function declaredFirst(files: { source: string; declaredAt?: string | null }[]): { edited: number; declaredFirst: number } {
  const edited = files.filter((f) => f.source === 'edit');
  return { edited: edited.length, declaredFirst: edited.filter((f) => !!f.declaredAt).length };
}
