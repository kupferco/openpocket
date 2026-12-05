import './testrefs.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { declaredFirst, isRunning, measureLines, measureOverlaps, overlapTiming } from './filemeasure.js';
import { fileLines } from './filetrackwire.js';

const decl = { tasks: 0, neverReported: 0, edited: 0, declaredFirst: 0 };

test('an overlap is early only while both tasks run and both reported', () => {
  assert.equal(overlapTiming({ bothReported: true, bothRunning: true }), 'early');
  assert.equal(overlapTiming({ bothReported: true, bothRunning: false }), 'late');
  assert.equal(overlapTiming({ bothReported: false, bothRunning: true }), 'late');
});

test('running means queued or working or a run going', () => {
  assert.equal(isRunning({ state: 'working' }), true);
  assert.equal(isRunning({ state: 'pr_open', runActive: true }), true);
  assert.equal(isRunning({ state: 'pr_open' }), false);
});

test('early overlaps of finished tasks without a conflict count as avoided', () => {
  const m = measureOverlaps(
    [
      { taskId: 1, otherId: 2, timing: 'early', paths: ['a.ts'], finished: true },
      { taskId: 1, otherId: 3, timing: 'early', paths: ['b.ts'], finished: false },
      { taskId: 4, otherId: 5, timing: 'late', paths: ['c.ts'], finished: true },
    ],
    [], new Map(), decl);
  assert.equal(m.overlaps, 3);
  assert.equal(m.early, 2);
  assert.equal(m.late, 1);
  assert.equal(m.avoided, 1);
  assert.equal(m.withConflict, 0);
});

test('an overlap whose shared file still conflicted is not avoided', () => {
  const m = measureOverlaps(
    [{ taskId: 1, otherId: 2, timing: 'early', paths: ['src/a.ts'], finished: true }],
    [{ taskId: 2, files: ['src/a.ts'] }], new Map(), decl);
  assert.equal(m.withConflict, 1);
  assert.equal(m.avoided, 0);
});

test('a folder-only declaration is not a shared file, so it is not counted as a conflict', () => {
  const m = measureOverlaps(
    [{ taskId: 1, otherId: 2, timing: 'early', paths: ['src/'], finished: true }],
    [{ taskId: 2, files: ['src/a.ts'] }], new Map(), decl);
  assert.equal(m.withConflict, 0);
});

test('a conflict on a file the task never reported is missed, only for tasks that reported', () => {
  const m = measureOverlaps([], [
    { taskId: 1, files: ['x.ts'] },
    { taskId: 1, files: ['a.ts'] },
    { taskId: 2, files: ['y.ts'] },
  ], new Map([[1, ['a.ts']]]), decl);
  assert.equal(m.conflicts, 3);
  assert.equal(m.conflictsMissed, 1);
});

test('declaration quality is a share of edits and of tasks, null without data', () => {
  const none = measureOverlaps([], [], new Map(), decl);
  assert.equal(none.declaredShare, null);
  assert.equal(none.neverReportedShare, null);
  const m = measureOverlaps([], [], new Map(), { tasks: 4, neverReported: 1, edited: 10, declaredFirst: 7 });
  assert.equal(m.declaredShare, 0.7);
  assert.equal(m.neverReportedShare, 0.25);
  assert.deepEqual(declaredFirst([{ source: 'edit', declaredAt: 'x' }, { source: 'edit' }, { source: 'declared' }]), { edited: 2, declaredFirst: 1 });
});

test('the History lines say it plainly', () => {
  assert.deepEqual(measureLines(measureOverlaps([], [], new Map(), decl)), ['No file tracking recorded yet.']);
  const lines = measureLines(measureOverlaps(
    [{ taskId: 1, otherId: 2, timing: 'early', paths: ['a.ts'], finished: true }], [], new Map(), { tasks: 4, neverReported: 1, edited: 10, declaredFirst: 7 }));
  assert.match(lines[0]!, /1 overlap between running tasks: 1 early.*0 late/);
  assert.match(lines[1]!, /1 conflict probably avoided, 0 overlaps still ended/);
  assert.match(lines[2]!, /70% of edited files were declared first, 25% of tasks never reported files/);
});

test('status lines list the files and the overlaps with task numbers', () => {
  const v = {
    from: 'reported' as const,
    files: [
      { path: 'a.ts', source: 'edit' as const, declaredFirst: true, at: null },
      { path: 'b.ts', source: 'edit' as const, declaredFirst: false, at: null },
      { path: 'c.ts', source: 'declared' as const, declaredFirst: false, at: null },
    ],
    workingOn: 'a.ts, b.ts, c.ts',
    overlaps: [{ taskId: 12, shared: ['a.ts'] }],
  };
  assert.deepEqual(fileLines(v, false), ['Working on: a.ts, b.ts, c.ts', 'Overlaps: OP-12 (a.ts).']);
  const full = fileLines(v, true).join('\n');
  assert.match(full, /- a\.ts \(declared, edited\)/);
  assert.match(full, /- b\.ts \(edited, not declared first\)/);
  assert.match(full, /- c\.ts \(declared\)/);
  assert.deepEqual(fileLines({ ...v, files: [], overlaps: [] }, false), []);
});
