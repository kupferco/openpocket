import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobMinutes, ledgerJobs, releaseFromBranch, whyRun } from './actionsledger.js';
import { usagePurpose, providerOf } from './usagetags.js';
import { combineUsage, parseCcusageDaily } from './ccusage.js';


test('bills a started job at least a whole minute', () => {
    assert.equal(jobMinutes('2026-12-01T10:00:00Z', '2026-12-01T10:00:09Z'), 1);
    assert.equal(jobMinutes('2026-12-01T10:00:00Z', '2026-12-01T10:02:01Z'), 3);
    assert.equal(jobMinutes(null, null), 0);
});
test('reads the feature from the branch', () => {
    assert.equal(releaseFromBranch('release/51-optimizing'), 51);
    assert.equal(releaseFromBranch('feat/x'), null);
});
test('says why a run happened', () => {
    assert.equal(whyRun({ path: '.github/workflows/openpocket.yml', event: 'workflow_dispatch' }), 'task_run');
    assert.equal(whyRun({ path: '.github/workflows/deploy.yml', event: 'pull_request', title: 'OpenPocket #5: Answer Q3' }), 'plan_answer');
    assert.equal(whyRun({ path: '.github/workflows/deploy.yml', event: 'pull_request', title: 'merge main into branch' }), 'merge_main');
    assert.equal(whyRun({ path: '.github/workflows/deploy.yml', event: 'pull_request', title: 'x', attempt: 2 }), 'rerun');
    assert.equal(whyRun({ path: '.github/workflows/deploy.yml', event: 'push', branch: 'release/4-a', title: 'x' }), 'feature_push');
    assert.equal(whyRun({ path: '.github/workflows/nightly.yml', event: 'schedule' }), 'nightly');
});
test('makes one row per started job with task and feature', () => {
    const rows = ledgerJobs({ id: 9, projectId: 1, path: '.github/workflows/deploy.yml', title: 'OpenPocket #716: x', event: 'pull_request', branch: 'release/51-a', prNumber: 3 },
      [{ id: 1, name: 'unit', conclusion: 'success', started_at: '2026-12-01T10:00:00Z', completed_at: '2026-12-01T10:01:10Z', labels: ['ubuntu-latest'] }, { id: 2, name: 'skipped', conclusion: 'skipped', started_at: null, completed_at: null }]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.taskId, 716);
    assert.equal(rows[0]!.releaseId, 51);
    assert.equal(rows[0]!.minutes, 2);
    assert.equal(rows[0]!.runner, 'ubuntu');
    assert.equal(rows[0]!.workflow, 'deploy.yml');
});

test('tags each kind of run', () => {
    assert.equal(usagePurpose({ entryKind: 'session', taskType: 'change', roundKind: 'start' }), 'first_run');
    assert.equal(usagePurpose({ entryKind: 'session', taskType: 'change', roundKind: 'followup' }), 'follow_up');
    assert.equal(usagePurpose({ entryKind: 'session', taskType: 'planning', roundKind: 'start' }), 'plan');
    assert.equal(usagePurpose({ entryKind: 'session', taskType: 'planning', roundKind: 'followup' }), 'plan_answer');
    assert.equal(usagePurpose({ entryKind: 'session', taskType: 'diagnosis', roundKind: 'start' }), 'diagnosis');
    assert.equal(usagePurpose({ entryKind: 'session', taskType: 'change', roundKind: 'followup', investigating: true }), 'investigation');
    assert.equal(usagePurpose({ entryKind: 'resolve', taskType: 'change', roundKind: 'start' }), 'conflict_resolver');
    assert.equal(usagePurpose({ entryKind: 'attempt', taskType: 'change', roundKind: 'start' }), 'retry');
    assert.equal(usagePurpose({ entryKind: 'session', taskType: 'change', roundKind: 'autopilot', autoAction: 'send_back' }), 'send_back');
});
test('names the provider', () => {
    assert.equal(providerOf('claude'), 'anthropic');
    assert.equal(providerOf('grok'), 'xai');
    assert.equal(providerOf(null), 'anthropic');
});

test('parses daily output and drops bad rows', () => {
    const d = parseCcusageDaily({ daily: [{ date: '2026-12-01', inputTokens: 10, outputTokens: 5, cacheCreationTokens: 2, cacheReadTokens: 3, totalCost: 1.5, modelsUsed: ['claude-sonnet'] }, { date: 'bad' }] });
    assert.equal(d.length, 1);
    assert.deepEqual(d[0], { day: '2026-12-01', inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2, costUsd: 1.5, models: ['claude-sonnet'] });
    assert.deepEqual(parseCcusageDaily(null), []);
});
test('totals both sides', () => {
    const c = combineUsage({ tokens: 300, costUsd: 1 }, { tokens: 100, costUsd: 2 });
    assert.deepEqual(c.total, { tokens: 400, costUsd: 3 });
    assert.equal(c.outsideShare, 0.25);
    assert.equal(combineUsage({ tokens: 0, costUsd: 0 }, { tokens: 0, costUsd: 0 }).outsideShare, null);
});
