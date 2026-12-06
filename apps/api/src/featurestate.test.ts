import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveRelease, mayHaveMerged, type StoredGoingOut } from './featurestate.js';

const now = Date.parse('2026-12-06T10:00:00Z');
const stored = (o: Partial<StoredGoingOut> = {}): StoredGoingOut => ({ state: 'going_out', prodState: 'deploying', stage: 'building', mergeSha: 'm1', deploySha: 'm1', prNumber: 132, goingOutAt: new Date(now - 60 * 60_000).toISOString(), goOutRequestedAt: null, ...o });
const merged = { merged: true, sha: 'm1', prNumber: 132 };
const noDeploy = { run: null, later: null, activeRuns: 0, commitRuns: 1 };

test('merged with a deploy run: Live on success', () => {
  const d = deriveRelease(stored(), merged, { ...noDeploy, run: { status: 'completed', conclusion: 'success' } }, now);
  assert.equal(d.state, 'live');
});

test('merged with a deploy run: failed with the reason, never Building', () => {
  const d = deriveRelease(stored(), merged, { ...noDeploy, run: { status: 'completed', conclusion: 'failure', url: 'https://run/1' } }, now);
  assert.equal(d.state, 'going_out');
  assert.equal(d.patch.prodState, 'failed');
  assert.match(d.note ?? '', /deploy failed.*https:\/\/run\/1/);
  assert.equal(d.failedRun, true);
});

test('a deploy still running: stage from the run', () => {
  assert.equal(deriveRelease(stored(), merged, { ...noDeploy, run: { status: 'waiting', conclusion: null } }, now).patch.prodState, 'approval');
  assert.equal(deriveRelease(stored(), merged, { ...noDeploy, run: { status: 'in_progress', conclusion: null } }, now).state, 'going_out');
});

test('a deploy that ends "nothing to deploy" is a successful run: plain Live, no special wording (OP-721 workflows)', () => {
  const d = deriveRelease(stored(), merged, { ...noDeploy, run: { status: 'completed', conclusion: 'success' } }, now);
  assert.equal(d.state, 'live');
  assert.equal(d.note, null);
  assert.equal(d.patch.prodState, 'live');
});

test('TRANSITION: merged and no production deploy run exists for the commit (before OP-721 workflows): simply Live', () => {
  // F28 / F53: runs exist for the commit (gitleaks), none is the deploy, none is active.
  const d = deriveRelease(stored({ state: 'open', prodState: 'deploying' }), merged, noDeploy, now);
  assert.equal(d.state, 'live');
  assert.equal(d.note, null, 'no special wording');
  // not yet known: GitHub shows nothing for the commit, or could not be read
  assert.equal(deriveRelease(stored(), merged, { ...noDeploy, commitRuns: 0 }, now).state, 'going_out');
  assert.equal(deriveRelease(stored(), merged, { ...noDeploy, commitRuns: null }, now).state, 'going_out');
  assert.equal(deriveRelease(stored(), merged, { ...noDeploy, activeRuns: 1 }, now).state, 'going_out');
  // a short bounded wait right after the merge
  assert.equal(deriveRelease(stored({ goingOutAt: new Date(now - 30_000).toISOString() }), merged, noDeploy, now).state, 'going_out');
});

test('impossible stored states are corrected from what GitHub says', () => {
  // open with a merge sha and prod_state deploying, no run: Building is impossible once merged
  const open = stored({ state: 'open', goingOutAt: null });
  assert.equal(mayHaveMerged(open), true);
  const failed = deriveRelease(open, merged, { ...noDeploy, run: { status: 'completed', conclusion: 'failure' } }, now);
  assert.equal(failed.state, 'going_out');
  assert.equal(failed.patch.state, 'going_out');
  // open + merge sha but GitHub says it was never merged: the traces go
  const never = deriveRelease(open, { merged: false, sha: null, prNumber: null }, null, now);
  assert.equal(never.state, 'open');
  assert.deepEqual(never.patch, { prodState: null, mergeSha: null, deploySha: null, prNumber: null });
  // open without traces but prod_state deploying: deploying with no run is impossible
  assert.deepEqual(deriveRelease(stored({ state: 'open', mergeSha: null, deploySha: null, prNumber: null }), null, null, now).patch, { prodState: null });
  // live with another prod state
  assert.deepEqual(deriveRelease(stored({ state: 'live', stage: 'live', prodState: 'deploying' }), null, null, now).patch, { prodState: 'live' });
  // GitHub unreadable: nothing changes
  assert.deepEqual(deriveRelease(open, null, null, now).patch, {});
  // a reverted feature (traces cleared) is just open
  assert.equal(mayHaveMerged(stored({ state: 'open', mergeSha: null, prNumber: null })), false);
});

test('going out with no merge on GitHub is released after a grace, not before', () => {
  const n = { merged: false, sha: null, prNumber: null };
  assert.equal(deriveRelease(stored({ mergeSha: null, deploySha: null, prNumber: null, goingOutAt: new Date(now - 60_000).toISOString() }), n, null, now).state, 'unchanged');
  assert.equal(deriveRelease(stored({ mergeSha: null, deploySha: null, prNumber: null }), n, null, now).state, 'open');
});
