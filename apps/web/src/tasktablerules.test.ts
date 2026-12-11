import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_COLUMNS, LIST_CHIPS, columnsForChip, featureCellOf, chipCounts, listColumns, rowsFor, type TableChip } from './tasktablerules.ts';
import { STAGE_CHIPS } from './tasks.ts';

test('the main Tasks list defaults are unchanged: the stage chips and the ten columns', () => {
  assert.deepEqual(LIST_CHIPS.map((c) => c.key), STAGE_CHIPS.map((c) => c.key));
  assert.deepEqual(listColumns({ selecting: false, showStage: false }), ['task', 'project', 'feature', 'status', 'updated', 'where', 'type', 'links']);
  assert.deepEqual(listColumns({ selecting: true, showStage: true }), ['select', 'task', 'project', 'feature', 'stage', 'status', 'updated', 'where', 'type', 'links']);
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

test('the Feature column is on in the main list and off on the feature page', () => {
  assert.ok(listColumns({ selecting: false, showStage: false }).includes('feature'));
  assert.ok(!FEATURE_COLUMNS.includes('feature'));
});

test('the Feature cell names the feature, and is empty for a task that goes to prod on its own', () => {
  assert.deepEqual(featureCellOf({ feature: { id: 7, number: 22, title: 'Feature mode' } }), { id: 7, label: '#22 Feature mode' });
  assert.equal(featureCellOf({ feature: null }), null);
  assert.equal(featureCellOf({}), null);
});

test('columns per chip: a chip with its own list uses it, the rest use the base columns', () => {
  const base = ['task', 'status'] as const;
  const per = { coding: ['task', 'where'] } as const;
  assert.deepEqual(columnsForChip([...base], { coding: [...per.coding] }, 'coding'), ['task', 'where']);
  assert.deepEqual(columnsForChip([...base], { coding: [...per.coding] }, 'checking'), ['task', 'status']);
  assert.deepEqual(columnsForChip([...base], undefined, 'coding'), ['task', 'status']);
});

import { FEATURE_LIST_COLUMNS, ROW_TYPES } from './tasktablerules.ts';
import { FEATURE_LIST_CHIPS } from './featurelistrules.ts';

test('row types: task keeps its chips and columns, feature has its own', () => {
  assert.equal(ROW_TYPES.task.chips, LIST_CHIPS);
  assert.deepEqual(ROW_TYPES.task.columns, listColumns({ selecting: false, showStage: false }));
  assert.equal(ROW_TYPES.feature.chips, FEATURE_LIST_CHIPS);
  assert.deepEqual(FEATURE_LIST_COLUMNS, ['featureTitle', 'project', 'stage', 'progress', 'status', 'updated', 'links']);
  assert.deepEqual(ROW_TYPES.task.squeeze.low, ['c-type', 'c-feat']);
});

test('a title can be renamed only in the window, never in a list row or card (OP #784)', async () => {
  const { titleEditableIn } = await import('./tasktablerules.ts');
  assert.equal(titleEditableIn('window'), true);
  assert.equal(titleEditableIn('list'), false);
});
