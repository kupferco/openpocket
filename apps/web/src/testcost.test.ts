import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testCostLine } from './tasks.ts';

test('test cost line says selected of total and seconds', () => {
  assert.equal(testCostLine({ testSeconds: 38, testsSelected: 41, testsTotal: 1282 }), 'Tests: 41 of 1282 selected, 38 s');
  assert.equal(testCostLine({ testSeconds: 70, testsSelected: null, testsTotal: null }), 'Tests: 70 s');
  assert.equal(testCostLine({ testSeconds: null, testsSelected: null, testsTotal: null }), '');
});
