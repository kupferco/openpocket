import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderBatch } from './batch.js';

const t = (id: number) => ({ id });

test('the task overlapping most with the others goes first', () => {
  const files = new Map([[1, ['a.ts']], [2, ['a.ts', 'b.ts']], [3, ['b.ts', 'a.ts']]]);
  assert.deepEqual(orderBatch([t(1), t(2), t(3)], files).map((x) => x.id), [2, 3, 1]);
});

test('no overlap keeps the requested order', () => {
  const files = new Map([[1, ['a.ts']], [2, ['b.ts']], [3, ['c.ts']]]);
  assert.deepEqual(orderBatch([t(3), t(1), t(2)], files).map((x) => x.id), [3, 1, 2]);
});

test('a single task and unknown files are left alone', () => {
  assert.deepEqual(orderBatch([t(5)], new Map()).map((x) => x.id), [5]);
  assert.deepEqual(orderBatch([t(2), t(1)], new Map()).map((x) => x.id), [2, 1]);
});

test('never adds or drops tasks', () => {
  const files = new Map([[1, ['x']], [2, ['x']], [3, ['y']]]);
  assert.deepEqual(orderBatch([t(3), t(1), t(2)], files).map((x) => x.id).sort(), [1, 2, 3]);
});
