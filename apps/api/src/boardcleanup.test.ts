import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCleanup, type CleanupFeature, type CleanupTask } from './boardcleanup.js';
import { featureIsBacklog } from './taskrules.js';

const f = (id: number, tasks: number, state = 'open'): CleanupFeature => ({ id, title: `F${id}`, state, tasks });
const t = (id: number, o: Partial<CleanupTask> = {}): CleanupTask => ({ id, title: `T${id}`, state: 'backlog', backlogPrevState: null, releaseId: 1, ...o });

test('only open features with no task at all are deleted; live, going out and any with tasks stay', () => {
  const p = planCleanup([f(1, 0), f(2, 3), f(3, 0, 'live'), f(4, 0, 'going_out'), f(5, 1), f(6, 0)], []);
  assert.deepEqual(p.deleteFeatures.map((x) => x.id), [1, 6]);
});

test('parked tasks go back to where they were, never-started ones stay not started', () => {
  const p = planCleanup([], [t(1, { backlogPrevState: 'pr_open' }), t(2), t(3, { releaseId: null }), t(4, { state: 'working' })]);
  assert.deepEqual(p.restoreParked.map((x) => x.id), [1]);
  assert.deepEqual(p.needFeature.map((x) => x.id), [3]);
});

test('after the reconcile nothing is left to do (idempotent)', () => {
  const p = planCleanup([f(1, 2)], [t(2), t(3)]);
  assert.deepEqual(p, { deleteFeatures: [], restoreParked: [], needFeature: [] });
});

test('a feature whose tasks are all not started is Backlog, an empty one is not', () => {
  assert.equal(featureIsBacklog({ tasksTotal: 2, notStarted: 2 }), true);
  assert.equal(featureIsBacklog({ tasksTotal: 2, notStarted: 1 }), false);
  assert.equal(featureIsBacklog({ tasksTotal: 0, notStarted: 0 }), false);
});

test('the reconcile runs at start, under the backfill lock, and never deletes a feature that has tasks', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  assert.match(readFileSync(join(here, 'index.ts'), 'utf8'), /await reconcileBoard\(/);
  const s = readFileSync(join(here, 'boardcleanup.ts'), 'utf8');
  assert.match(s, /withBackfillLock/);
  assert.match(s, /f\.state === 'open' && f\.tasks === 0/);
});
