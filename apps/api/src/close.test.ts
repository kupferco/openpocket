import { test } from 'node:test';
import assert from 'node:assert/strict';
import { archiveBlocker, markLiveBlocker, closeBlocker, isTaskArchived, mergedNotLive, MERGED_NOT_LIVE, taskStatus } from './status.js';

const status = (state: string, runActive = false) =>
  taskStatus({ prodState: 'live', state, runActive, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false } as never);
const t = (state: string, runActive = false) => ({ state: state as never, runActive, status: status(state, runActive) });

test('close: an open task with a PR can be closed in one step, no code needed', () => {
  assert.equal(closeBlocker(t('preview_ready'), { merged: false }), null);
  assert.equal(closeBlocker(t('working', true), null), null);
});

test('close: a merged or live task is refused, and so is one already closed', () => {
  assert.match(closeBlocker(t('merged'), { merged: true })!, /already live/);
  assert.match(closeBlocker(t('preview_ready'), { merged: true })!, /already merged/);
  assert.match(closeBlocker(t('closed'), { merged: false })!, /already closed/);
});

test('archive: any task with nothing running, failed ones included', () => {
  assert.equal(archiveBlocker(t('merged')), null); // live: the production deploy finished
  assert.equal(archiveBlocker(t('closed')), null);
  assert.equal(archiveBlocker(t('stopped')), null);
  assert.equal(archiveBlocker(t('preview_ready')), null);
  const failed = { state: 'failed', runActive: false, status: taskStatus({ state: 'failed', runActive: false, lastNote: 'x', summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false }) };
  assert.equal(failed.status.key, 'diagnose'); // cause unknown: find out first
  assert.equal(archiveBlocker(failed), null);
  const prodFailed = { state: 'merged', runActive: false, status: taskStatus({ prodState: 'failed', state: 'merged', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false }) };
  assert.equal(prodFailed.status.waiting, 'Find out what failed: The production deploy failed');
  assert.equal(archiveBlocker(prodFailed), null);
  const manual = { state: 'merged', runActive: false, status: taskStatus({ manual: 'r', state: 'merged', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false }) };
  assert.equal(archiveBlocker(manual), null);
});

test('archive: refused while running, queued or deploying, with a reason', () => {
  assert.match(archiveBlocker(t('working', true))!, /still running/);
  assert.match(archiveBlocker(t('stopped', true))!, /still running/);
  assert.match(archiveBlocker({ ...t('preview_ready'), followups: [{}] })!, /follow-ups queued/);
  const deploying = { state: 'merged', runActive: false, status: taskStatus({ prodState: 'approval', state: 'merged', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false }) };
  assert.match(archiveBlocker(deploying)!, /deploy is in progress/);
});

test('archive: merged but not live warns, live does not', () => {
  assert.ok(mergedNotLive({ state: 'merged', prodState: 'failed' }));
  assert.ok(mergedNotLive({ state: 'merged', prodState: null }));
  assert.ok(!mergedNotLive({ state: 'merged', prodState: 'live' }));
  assert.ok(!mergedNotLive({ state: 'failed', prodState: null }));
  assert.match(MERGED_NOT_LIVE, /merged but not live in production yet\. Archive anyway\?$/);
});

test('archived tasks are quiet: by hand, automatically, but not when kept active', () => {
  const live = status('merged');
  assert.ok(isTaskArchived({ archiveOverride: 'archived', status: taskStatus({ state: 'failed', runActive: false, lastNote: 'x', summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false }), updatedAt: new Date().toISOString() }));
  assert.ok(!isTaskArchived({ archiveOverride: null, status: live, updatedAt: new Date().toISOString() }));
  assert.ok(isTaskArchived({ archiveOverride: null, status: live, updatedAt: '2020-01-01T00:00:00Z' }));
  assert.ok(!isTaskArchived({ archiveOverride: 'active', status: live, updatedAt: '2020-01-01T00:00:00Z' }));
});

test('mark live: a merged task stuck on deploying or failed can be marked live', () => {
  assert.equal(markLiveBlocker({ state: 'merged', prodState: 'deploying' }), null);
  assert.equal(markLiveBlocker({ state: 'merged', prodState: 'failed' }), null);
  assert.equal(markLiveBlocker({ state: 'merged', prodState: null }), null);
  assert.match(markLiveBlocker({ state: 'merged', prodState: 'live' })!, /already live/);
  assert.match(markLiveBlocker({ state: 'preview_ready', prodState: null })!, /merged/);
});
