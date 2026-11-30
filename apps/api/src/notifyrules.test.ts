import test from 'node:test';
import assert from 'node:assert/strict';
import { decidePush, isQuietState, QUIET_STATES, budgetNoteIssues, type PushInput } from './notifyrules.js';
import { moneyAlerts, actionsAlerts } from './usagelimits.js';

const base: PushInput = { wanted: true, strict: false, kind: 'update', state: 'pr_open', notifyLive: false, legacy: true };

test('quiet states never push; the owner states do', () => {
  assert.deepEqual([...QUIET_STATES].sort(), ['awaiting', 'backlog', 'merged', 'prod_queued', 'queued', 'working']);
  for (const state of QUIET_STATES) assert.equal(decidePush({ ...base, state, kind: 'update' }).push, false, state);
  for (const state of ['pr_open', 'preview_ready', 'prod_skipped', 'stopped', 'failed']) assert.equal(decidePush({ ...base, state }).push, true, state);
  assert.equal(isQuietState('weird'), false); // unknown needs the owner
});

test('a failure or manual step pushes even from a quiet state', () => {
  assert.equal(decidePush({ ...base, state: 'working', kind: 'failed' }).push, true);
  assert.equal(decidePush({ ...base, state: 'merged', kind: 'manual' }).push, true);
});

test('going live and live push only when asked for, per user', () => {
  assert.equal(decidePush({ ...base, state: 'merged', kind: 'live', notifyLive: false }).push, false);
  assert.equal(decidePush({ ...base, state: 'merged', kind: 'live', notifyLive: true }).push, true);
  assert.equal(decidePush({ ...base, state: 'merged', prodState: 'live', kind: 'update', notifyLive: false }).push, false);
  assert.equal(decidePush({ ...base, state: 'merged', kind: 'live', notifyLive: true, wanted: false }).push, false);
});

test('budget events always push; strict sends everything; quiet-by-default stays quiet', () => {
  assert.equal(decidePush({ ...base, state: null, wanted: false, budget: true }).why, 'budget');
  assert.equal(decidePush({ ...base, state: 'working', strict: true }).push, true);
  assert.equal(decidePush({ ...base, quietByDefault: true }).push, false);
});

test('every budget alert says what is spent and what to do; the 100% ones say what is paused', () => {
  const money = [
    ...moneyAlerts({ level: 'over', usedUsd: 120, limitUsd: 100 } as never, '2026-11'),
    ...moneyAlerts({ level: 'warn80', usedUsd: 85, limitUsd: 100 } as never, '2026-11'),
  ];
  const actions = actionsAlerts({ level: 'over', usedUsd: 70, budgetUsd: 60, runsOutOn: '2026-11-28' } as never, '2026-11');
  for (const a of [...money, ...actions]) assert.deepEqual(budgetNoteIssues(a), [], a.status);
  for (const a of [...money, ...actions].filter((x) => x.key.endsWith(':100'))) assert.match(a.status, /Paused/i, a.key);
});
