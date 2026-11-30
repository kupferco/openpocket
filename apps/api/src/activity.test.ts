import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVE_STATES, listQuery, mapActivity } from './repos/activity.js';

test('listQuery with no filters is newest first with a default limit', () => {
  const { sql, params } = listQuery({});
  assert.ok(!sql.includes('WHERE'));
  assert.match(sql, /ORDER BY a\.id DESC LIMIT \$1/);
  assert.deepEqual(params, [50]);
});

test('listQuery numbers its parameters across filters', () => {
  const { sql, params } = listQuery({ projectId: 3, before: 90, activeOnly: true, limit: 10 });
  assert.match(sql, /a\.project_id = \$1 AND a\.id < \$2 AND \(t\.state = ANY\(\$3\) OR t\.run_active\)/);
  assert.match(sql, /LIMIT \$4$/);
  assert.deepEqual(params, [3, 90, ACTIVE_STATES, 10]);
});

test('listQuery clamps the limit and filters by task', () => {
  assert.deepEqual(listQuery({ taskId: 7, limit: 9999 }).params, [7, 200]);
  assert.deepEqual(listQuery({ limit: 0 }).params, [1]);
});

test('mapActivity turns a row into the API shape', () => {
  const a = mapActivity({
    id: '5', at: new Date('2026-01-02T03:04:05Z'), kind: 'preview', title: 'P: T is ready', body: 'b', pushed: true,
    project_id: '2', project_name: 'P', task_id: null, task_title: null, task_state: null,
    link: 'https://x', pr_url: null, run_url: null, preview_url: null,
  });
  assert.equal(a.id, 5);
  assert.equal(a.taskId, null);
  assert.equal(a.at, '2026-01-02T03:04:05.000Z');
  assert.equal(a.projectId, 2);
});

import { pushDropReason, settleOutcome } from './activity.js';

const base = { archived: false, runActive: false, statusKey: 'ready' as const, statusLabel: 'Ready for you' };

test('pushDropReason lets a push through when the task is where it should be', () => {
  assert.equal(pushDropReason(base), null);
  assert.equal(pushDropReason(base, ['ready', 'fixing']), null);
});

test('pushDropReason drops archived tasks quietly and running rounds with a reason', () => {
  assert.deepEqual(pushDropReason({ ...base, archived: true }), { quiet: true, reason: 'the task is archived' });
  assert.match(pushDropReason({ ...base, runActive: true })!.reason, /round is running/);
});

test('pushDropReason drops a push for a stage the task has left', () => {
  const d = pushDropReason({ ...base, statusKey: 'deploying', statusLabel: 'Going live' }, ['ready']);
  assert.equal(d?.quiet, false);
  assert.match(d!.reason, /moved on.*Going live/);
});

import { quietAutoRound } from './activity.js';

test('quietAutoRound keeps automatic rounds silent unless they failed', () => {
  assert.equal(quietAutoRound('auto', { failed: false }), true);
  assert.equal(quietAutoRound('auto', { failed: true }), false);
  assert.equal(quietAutoRound('owner', { failed: false }), false);
});

test('settleOutcome: an owner follow-up is announced only when Ready for you or Needs action', () => {
  assert.equal(settleOutcome('ready'), 'ready');
  assert.equal(settleOutcome('fixing'), 'needs_action');
  assert.equal(settleOutcome('manual'), 'needs_action');
  assert.equal(settleOutcome('working'), null);
  assert.equal(settleOutcome('nopreview'), null);
});
