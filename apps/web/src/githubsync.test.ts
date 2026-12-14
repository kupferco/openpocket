import test from 'node:test';
import assert from 'node:assert/strict';
import { syncItems } from './githubsync.ts';

test('syncItems drops repeats and caps the list', () => {
  assert.deepEqual(syncItems({ taskIds: [1, 1, 2] }).taskIds, [1, 2]);
  assert.equal(syncItems({ taskIds: Array.from({ length: 100 }, (_, i) => i + 1) }).taskIds!.length, 25);
  assert.equal(syncItems({ featureIds: [1, 2, 3, 4, 5, 6, 7] }).featureIds!.length, 5);
});
