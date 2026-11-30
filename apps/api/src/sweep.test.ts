import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDue, runSteps, sweepOnce } from './sweep.js';
import type { Task } from './repos/tasks.js';

const t = (o: Partial<Task>): Task => ({ id: 1, state: 'pr_open', runActive: false, checks: null, previewDeploy: null, ...o }) as Task;

test('a stale stage is refreshed by the sweep without task_status', async () => {
  // Stored as in progress; refresh() is what reads GitHub and saves the new stage.
  const stored = { ...t({ id: 14, state: 'working', runActive: true }) };
  const refreshed: number[] = [];
  const done = await sweepOnce({
    list: async () => [stored],
    refresh: async (id) => { refreshed.push(id); stored.state = 'preview_ready'; },
    last: new Map(),
  });
  assert.deepEqual(done, [14]);
  assert.deepEqual(refreshed, [14]);
  assert.equal(stored.state, 'preview_ready');
});

test('finished tasks are never read; moving tasks every minute, waiting ones every ten', () => {
  const now = 1_000_000_000;
  assert.equal(isDue(t({ state: 'failed' }), undefined, now), false);
  assert.equal(isDue(t({ state: 'merged', prodState: 'live' }), undefined, now), false);
  assert.equal(isDue(t({ state: 'working' }), now - 61_000, now), true);
  assert.equal(isDue(t({ state: 'working' }), now - 10_000, now), false);
  assert.equal(isDue(t({ state: 'preview_ready', checks: 'passed' }), now - 120_000, now), false);
  assert.equal(isDue(t({ state: 'preview_ready', checks: 'passed' }), now - 601_000, now), true);
});

test('one task failing to refresh does not stop the others', async () => {
  const errors: number[] = [];
  const done = await sweepOnce({
    list: async () => [t({ id: 1, state: 'working' }), t({ id: 2, state: 'working' })],
    refresh: async (id) => { if (id === 1) throw new Error('boom'); },
    last: new Map(),
    onError: (id) => errors.push(id),
  });
  assert.deepEqual(errors, [1]);
  assert.deepEqual(done, [2]);
});

test('a task showing checks running is refreshed every minute, so finished checks are picked up', () => {
  const now = 1_000_000_000;
  const stuck = t({ state: 'preview_ready', checks: 'running' });
  assert.equal(isDue(stuck, now - 61_000, now), true);
  assert.equal(isDue(t({ state: 'prod_queued' as Task['state'] }), now - 601_000, now), true);
});

test('a sweep step that throws or hangs does not skip the later ones', async () => {
  const ran: string[] = [];
  const errors: string[] = [];
  const failed = await runSteps(
    [
      ['a', async () => { throw new Error('boom'); }],
      ['b', () => new Promise(() => undefined)],
      ['prod queue', async () => { ran.push('prod queue'); }],
    ],
    (n) => errors.push(n),
    20,
  );
  assert.deepEqual(ran, ['prod queue']);
  assert.deepEqual(failed, ['a', 'b']);
  assert.deepEqual(errors, ['a', 'b']);
});
