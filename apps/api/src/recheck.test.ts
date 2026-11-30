import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsRecheck } from './recheck.js';
import { failedRunIds } from './github.js';

const base = { pushed: false, outcome: 'success', interrupted: false, pushFailed: false, checks: 'failed' as string | null };

test('no new commit and red checks: re-run', () => assert.equal(needsRecheck(base), true));
test('new commit, passing checks, stopped, push failure or failed run: no re-run', () => {
  assert.equal(needsRecheck({ ...base, pushed: true }), false);
  assert.equal(needsRecheck({ ...base, checks: 'passed' }), false);
  assert.equal(needsRecheck({ ...base, checks: null }), false);
  assert.equal(needsRecheck({ ...base, interrupted: true }), false);
  assert.equal(needsRecheck({ ...base, pushFailed: true }), false);
  assert.equal(needsRecheck({ ...base, outcome: 'failure' }), false);
});

test('only the newest failed run of each workflow is re-run', () => {
  const ids = failedRunIds([
    { id: 1, name: 'CI', event: 'pull_request', status: 'completed', conclusion: 'failure', created_at: '2026-01-01T10:00:00Z' },
    { id: 2, name: 'CI', event: 'pull_request', status: 'completed', conclusion: 'failure', created_at: '2026-01-01T11:00:00Z' },
    { id: 3, name: 'Deploy', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-01-01T11:00:00Z' },
    { id: 4, name: 'Lint', event: 'pull_request', status: 'in_progress', conclusion: null, created_at: '2026-01-01T11:00:00Z' },
  ]);
  assert.deepEqual(ids, [2]);
  assert.deepEqual(failedRunIds([]), []);
});
