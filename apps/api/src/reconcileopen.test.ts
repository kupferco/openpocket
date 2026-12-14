import test from 'node:test';
import assert from 'node:assert/strict';
import { dueItems } from './reconcileopen.js';

test('items read within the gap are skipped, the rest are capped', () => {
  const last = new Map([['t1', 5000]]);
  assert.deepEqual(dueItems(['t1', 't2', 't2'], last, 9000, 8000), ['t2']);
  assert.deepEqual(dueItems(['t1'], last, 20000, 8000), ['t1']);
  assert.equal(dueItems(Array.from({ length: 50 }, (_, i) => `t${i}`), new Map(), 1e6, 8000, 25).length, 25);
});
