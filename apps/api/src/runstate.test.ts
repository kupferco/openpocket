import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN_GRACE_MS, RUN_MISSING_MS, runIsStale } from './runstate.js';

const now = Date.parse('2026-01-01T12:00:00Z');
const ago = (ms: number) => new Date(now - ms).toISOString();
const task = (ms: number, runActive = true) => ({ runActive, updatedAt: ago(ms) });

// The conclusion doesn't matter: only that GitHub says the run is over.
for (const conclusion of ['success', 'failure', 'cancelled', 'timed_out']) {
  test(`a run that ended with ${conclusion} whose report never came is stale`, () => {
    const run = { status: 'completed', conclusion } as never;
    assert.equal(runIsStale(task(RUN_GRACE_MS + 1000), run, now), true);
  });
}

test('a run that is still going is never stale', () => {
  assert.equal(runIsStale(task(3600_000), { status: 'in_progress' }, now), false);
  assert.equal(runIsStale(task(3600_000), { status: 'queued' }, now), false);
});

test('a finished run is not trusted right after dispatch (it may be the previous one)', () => {
  assert.equal(runIsStale(task(5000), { status: 'completed' }, now), false);
});

test('no run on GitHub: stale only after a long wait', () => {
  assert.equal(runIsStale(task(RUN_MISSING_MS - 1000), null, now), false);
  assert.equal(runIsStale(task(RUN_MISSING_MS + 1000), null, now), true);
});

test('nothing to clear when no run is flagged active', () => {
  assert.equal(runIsStale(task(3600_000, false), { status: 'completed' }, now), false);
});
