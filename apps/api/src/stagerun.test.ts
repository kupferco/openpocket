import test from 'node:test';
import assert from 'node:assert/strict';
import { runStage, markLiveGuard } from './stagerun.js';
import { median, typicalSeconds, readAfterMs, overran, stageOfFinishedRun, inFlightStage } from './durations.js';

const j = (name: string, status: string, conclusion: string | null = null) => ({ name, status, conclusion });

test('tests running, deploy queued = Checking (tasks 602, 603)', () => {
  assert.equal(runStage([j('check', 'in_progress'), j('deploy', 'queued'), j('sync-staging', 'queued')], null), 'checking');
});
test('deploy job running = Going live; sync-staging too', () => {
  assert.equal(runStage([j('check', 'completed', 'success'), j('deploy', 'in_progress')], null), 'deploying');
  assert.equal(runStage([j('check', 'completed', 'success'), j('deploy', 'completed', 'success'), j('sync-staging', 'in_progress')], null), 'deploying');
});
test('declared job decides; no jobs read means Going live', () => {
  assert.equal(runStage([j('build', 'in_progress'), j('hosting', 'queued')], 'hosting'), 'checking');
  assert.equal(runStage([], null), 'deploying');
});
test('Mark as live is blocked while a run is active, override passes', () => {
  assert.match(markLiveGuard(1, false)!, /still active/);
  assert.equal(markLiveGuard(1, true), null);
  assert.equal(markLiveGuard(0, false), null);
});

test('median and typical need enough history', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 3);
  assert.equal(typicalSeconds([60, 70, 80]), null);
  assert.equal(typicalSeconds([60, 70, 80, 90, 100]), 80);
});
test('read live after twice the typical time, capped by the fixed deadline, floored at 2 min', () => {
  assert.equal(readAfterMs(null, 15), 15 * 60_000);
  assert.equal(readAfterMs(300, 15), 10 * 60_000);
  assert.equal(readAfterMs(30, 15), 2 * 60_000);
  assert.equal(readAfterMs(900, 10), 10 * 60_000);
  assert.equal(overran(11 * 60_000, 300, 15), true);
  assert.equal(overran(9 * 60_000, 300, 15), false);
});
test('finished runs are classified into stages; failures are not typical', () => {
  const r = { branch: 'main', defaultBranch: 'main', path: '.github/workflows/control-ui.yml', name: 'Control UI hosting', event: 'push', startedAt: '2026-11-28T10:00:00Z', endedAt: '2026-11-28T10:03:00Z', conclusion: 'success', prodWorkflow: 'control-ui.yml' };
  assert.deepEqual(stageOfFinishedRun(r), { stage: 'deploy', seconds: 180 });
  assert.equal(stageOfFinishedRun({ ...r, conclusion: 'failure' }), null);
  assert.equal(stageOfFinishedRun({ ...r, path: '.github/workflows/test.yml' }), null);
  assert.equal(stageOfFinishedRun({ ...r, branch: 'feat/x', path: '.github/workflows/ci.yml' })?.stage, 'checks');
  assert.equal(stageOfFinishedRun({ ...r, branch: 'feat/x', path: '.github/workflows/preview.yml' })?.stage, 'preview');
  assert.equal(stageOfFinishedRun({ ...r, branch: 'staging' })?.stage, 'staging');
});
test('in-flight stage of a task', () => {
  assert.equal(inFlightStage({ state: 'merged', prodState: 'checking' }), 'deploy');
  assert.equal(inFlightStage({ state: 'prod_queued' }), 'merge');
  assert.equal(inFlightStage({ state: 'pr_open', checks: 'running' }), 'checks');
  assert.equal(inFlightStage({ state: 'pr_open', checks: 'passed' }), null);
});

import { taskStatus } from './status.js';
import { boardGroup } from './status.js';

test('a merged task whose run is still in its tests is Checking (In progress), not Going live', () => {
  const base = { state: 'merged', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: 'passed', checksDetail: null, conflicts: false };
  const checking = taskStatus({ ...base, prodState: 'checking' });
  assert.equal(checking.label, 'Checking');
  assert.equal(boardGroup(checking), 'In progress');
  const deploying = taskStatus({ ...base, prodState: 'deploying' });
  assert.equal(boardGroup(deploying), 'Going live');
});
