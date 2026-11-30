import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeStuck, nextStep, bugLine, STUCK_GRACE_MS, AGENT_SILENCE_MS, type StuckInput, type StuckRecord } from './stuck.js';
import { defaultSettings } from './settings.js';

const S = defaultSettings();
const NOW = 10_000_000_000;
const min = (n: number) => n * 60_000;
const base = (o: Partial<StuckInput>): StuckInput => ({ id: 7, state: 'pr_open', since: NOW, now: NOW, phase: null, runActive: false, lastProgressAt: null, dispatchPending: false, durableTrain: false, ...o });

test('not stuck until 20 minutes past the deadline', () => {
  const t = (idle: number) => judgeStuck(base({ phase: 'checks', since: NOW - min(idle) }), S);
  assert.equal(t(15 + 19), null);
  const c = t(15 + 21)!;
  assert.equal(c.deadlineKey, 'deadline_checks');
  assert.equal(c.missingEvent, 'checks.changed');
  assert.equal(c.overdueMinutes, 1);
  assert.match(bugLine(c), /checks.changed never arrived/);
});

test('the deadline follows the project settings', () => {
  const c = judgeStuck(base({ phase: 'preview', since: NOW - min(60) }), { ...S, deadline_preview: 60 });
  assert.equal(c, null); // 60 + 20 > 60
  assert.ok(judgeStuck(base({ phase: 'preview', since: NOW - min(81) }), { ...S, deadline_preview: 60 }));
});

test('owner-owned and idle states are never stuck', () => {
  for (const state of ['preview_ready', 'awaiting', 'backlog', 'stopped', 'closed', 'failed', 'prod_skipped', 'on_staging'])
    assert.equal(judgeStuck(base({ state, since: 0 }), S), null, state);
  // pr_open with nothing running is Ready for the owner
  assert.equal(judgeStuck(base({ phase: null, since: 0 }), S), null);
});

test('an unknown state needs the owner at once', () => {
  const c = judgeStuck(base({ state: 'weird', since: NOW }), S)!;
  assert.equal(c.unknownState, true);
  assert.equal(nextStep(c, null), 'mark');
  assert.equal(c.button, 'Look at it');
});

test('agent: quiet for 5 minutes asks GitHub, no total limit', () => {
  assert.equal(judgeStuck(base({ state: 'working', runActive: true, since: NOW - min(300), lastProgressAt: NOW - min(4) }), S), null);
  const c = judgeStuck(base({ state: 'working', runActive: true, since: NOW - min(300), lastProgressAt: NOW - AGENT_SILENCE_MS - 1 }), S)!;
  assert.equal(c.retry, 'check_run');
});

test('queued run that never started is re-dispatched once', () => {
  assert.equal(judgeStuck(base({ state: 'queued', since: NOW - STUCK_GRACE_MS + 1 }), S), null);
  assert.equal(judgeStuck(base({ state: 'queued', dispatchPending: true, since: NOW - STUCK_GRACE_MS - 1 }), S)!.retry, 'redispatch');
});

test('prod: queued waits for the train, merged for the deploy report; a durable train restarts the batch', () => {
  const q = judgeStuck(base({ state: 'prod_queued', durableTrain: true, since: NOW - min(31) }), S)!;
  assert.equal(q.deadlineKey, 'deadline_queued_for_prod');
  assert.equal(q.retry, 'restart_batch');
  assert.equal(judgeStuck(base({ state: 'prod_queued', durableTrain: false, since: NOW - min(31) }), S)!.retry, 'reread_github');
  const m = judgeStuck(base({ state: 'merged', prodState: 'deploying', since: NOW - min(31) }), S)!;
  assert.equal(m.missingEvent, 'deploy.reported');
  assert.equal(judgeStuck(base({ state: 'merged', prodState: 'live', since: 0 }), S), null);
  assert.equal(judgeStuck(base({ state: 'merged', prodState: 'approval', since: 0 }), S), null);
});

test('one quiet retry, then marked, then left alone', () => {
  const c = judgeStuck(base({ phase: 'checks', since: NOW - min(60) }), S)!;
  assert.equal(nextStep(c, null), 'retry');
  const prev: StuckRecord = { what: c.what, missingEvent: c.missingEvent, state: 'pr_open', since: 'x', retriedAt: 'y', marked: false, button: 'Retry' };
  assert.equal(nextStep(c, prev), 'mark');
  assert.equal(nextStep(c, { ...prev, marked: true }), 'wait');
  assert.equal(nextStep(c, { ...prev, state: 'queued' }), 'retry'); // a different stage starts over
});
