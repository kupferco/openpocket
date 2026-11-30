import test from 'node:test';
import assert from 'node:assert/strict';
import { taskStatus, isRunning, type StatusInput } from './status.js';
import { groupOf } from './taskgroups.js';
import { ignoreRunReport, jobIdFromRunUrl } from './runstate.js';

const NOW = Date.parse('2026-11-19T00:00:00Z');
const base = (extra: Partial<StatusInput>): StatusInput => ({
  state: 'pr_open', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null,
  conflicts: false, previewDeploy: null, codeChanged: true, ...extra,
} as StatusInput);
const group = (extra: Partial<StatusInput>) => groupOf({ status: taskStatus(base(extra)), updatedAt: '2026-11-18T23:00:00Z' }, NOW);

test('an open machine job is a run: never Needs action, whatever the stored flag says', () => {
  for (const state of ['queued', 'working', 'pr_open', 'preview_ready', 'failed', 'no_changes', 'prod_skipped']) {
    assert.equal(group({ state, runActive: false, jobOpen: true }), 'in_progress', state);
  }
});

test('queued or working with follow-ups waiting counts as running', () => {
  assert.equal(isRunning({ state: 'working', runActive: false, followups: 1 }), true);
  assert.equal(group({ state: 'queued', followups: 2 }), 'in_progress');
  assert.notEqual(group({ state: 'pr_open', followups: 2 }), 'in_progress');
});

test('contract: every task_status "Working" lands in the In progress group', () => {
  const states = ['queued', 'working', 'pr_open', 'preview_ready', 'failed', 'no_changes', 'prod_skipped', 'merged', 'prod_queued', 'stopped'];
  for (const state of states) for (const runActive of [true, false]) for (const jobOpen of [true, false]) for (const followups of [0, 1]) for (const checks of [null, 'running', 'passed']) {
    const status = taskStatus(base({ state, runActive, jobOpen, followups, checks }));
    if (status.key !== 'working' || status.waiting !== null) continue;
    assert.equal(groupOf({ status, updatedAt: '2026-11-18T23:00:00Z' }, NOW), 'in_progress', JSON.stringify({ state, runActive, jobOpen, followups, checks }));
  }
});

test('a run report is handled once and never clears a newer run', () => {
  const url = 'https://op.example/run-log?task=7&job=12';
  assert.equal(jobIdFromRunUrl(url), 12);
  assert.equal(jobIdFromRunUrl('https://github.com/a/b/actions/runs/1'), null);
  assert.equal(ignoreRunReport(url, { jobId: 12 }, { jobId: 12, status: 'leased' }), null);
  assert.ok(ignoreRunReport(url, { jobId: 13 }, { jobId: 12, status: 'done' }));
  assert.ok(ignoreRunReport(url, null, { jobId: 12, status: 'done' }));
  assert.equal(ignoreRunReport('https://github.com/a/b/actions/runs/1', null, null), null);
  assert.ok(ignoreRunReport('https://github.com/a/b/actions/runs/1', { jobId: 13 }, null));
});
