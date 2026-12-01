import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_COLUMNS, LIST_CHIPS, chipCounts, listColumns, rowsFor, type TableChip } from './tasktablerules.ts';
import { STAGE_CHIPS } from './tasks.ts';

test('the main Tasks list defaults are unchanged: the stage chips and the nine columns', () => {
  assert.deepEqual(LIST_CHIPS.map((c) => c.key), STAGE_CHIPS.map((c) => c.key));
  assert.deepEqual(listColumns({ selecting: false, showStage: false }), ['task', 'project', 'status', 'updated', 'where', 'type', 'links']);
  assert.deepEqual(listColumns({ selecting: true, showStage: true }), ['select', 'task', 'project', 'stage', 'status', 'updated', 'where', 'type', 'links']);
});

test('the feature page passes its own columns', () => {
  assert.deepEqual(FEATURE_COLUMNS, ['task', 'status', 'updated', 'where']);
});

test('chips are whatever the caller passes, with a count each; "all" counts every row', () => {
  const chips: TableChip[] = [{ key: 'all', label: 'All' }, { key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'none', label: 'Empty' }];
  const rows = ['a', 'a', 'b'];
  assert.deepEqual(chipCounts(chips, rows, (r) => r).map((c) => [c.key, c.count]), [['all', 3], ['a', 2], ['b', 1], ['none', 0]]);
});

test('a chip shows only its rows; "all" shows everything', () => {
  const rows = [{ s: 'a' }, { s: 'b' }, { s: 'a' }];
  assert.equal(rowsFor('a', rows, (r) => r.s).length, 2);
  assert.equal(rowsFor('all', rows, (r) => r.s).length, 3);
  assert.equal(rowsFor('zzz', rows, (r) => r.s).length, 0);
});
