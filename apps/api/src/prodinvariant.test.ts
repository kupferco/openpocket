import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffTrain } from './prodinvariant.js';

test('diffTrain: agreement is empty, each kind of difference is named', () => {
  const ok = { queuedTasks: [{ id: 1, projectId: 1 }], rows: [{ taskId: 1, batchId: 1 }] };
  assert.deepEqual(diffTrain(ok), []);
  assert.match(diffTrain({ ...ok, rows: [] })[0]!, /no live member row/);
  assert.ok(diffTrain({ ...ok, rows: [...ok.rows, { taskId: 1, batchId: 2 }] }).some((d) => /2 live member rows/.test(d)));
  assert.ok(diffTrain({ ...ok, queuedTasks: [] }).some((d) => /not prod_queued/.test(d)));
});
