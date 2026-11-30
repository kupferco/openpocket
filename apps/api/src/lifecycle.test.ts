import test from 'node:test';
import assert from 'node:assert/strict';
import { LIFECYCLE, LIFECYCLE_STATES, STATE_INFO, nextStates, move, checkMove, askFor, lifecycleMermaid, rowsFor, isMachineOwned } from './lifecycle.js';
import { DEADLINE_KEYS } from './settings.js';
import { taskMachine } from './taskmachine.js';

test('every machine-owned state has a deadline or a liveness check; owner approval and awaiting have none', () => {
  for (const s of LIFECYCLE_STATES) {
    const i = STATE_INFO[s];
    if (isMachineOwned(s)) assert.ok(i.deadlines.length > 0 || i.liveness, `${s} needs a deadline`);
    else assert.equal(i.deadlines.length, 0, `${s} must not have a deadline`);
  }
  assert.equal(STATE_INFO.awaiting.deadlines.length, 0);
  assert.equal(STATE_INFO.preview_ready.deadlines.length, 0);
});

test('deadline keys are real settings and every setting deadline is used', () => {
  const used = new Set(LIFECYCLE_STATES.flatMap((s) => STATE_INFO[s].deadlines));
  for (const k of used) assert.ok((DEADLINE_KEYS as readonly string[]).includes(k), k);
  for (const k of DEADLINE_KEYS) assert.ok(used.has(k), `${k} is not used by any state`);
});

test('rows only name known states', () => {
  for (const r of LIFECYCLE) { assert.ok(LIFECYCLE_STATES.includes(r.from), r.from); for (const t of r.to) assert.ok(LIFECYCLE_STATES.includes(t), t); }
});

test('everything the old spike machine allowed is in the table', () => {
  for (const [from, s] of Object.entries(taskMachine.states))
    for (const [ev, targets] of Object.entries(s.on ?? {})) for (const to of targets ?? [])
      assert.ok(nextStates('change', from, ev as never).includes(to as never), `${from} -${ev}-> ${to}`);
});

test('planning tasks have no preview or staging', () => {
  assert.ok(rowsFor('planning').every((r) => r.from !== 'preview_ready' && r.from !== 'on_staging' && !r.to.includes('preview_ready') && !r.to.includes('on_staging')));
  assert.deepEqual(nextStates('planning', 'pr_open', 'checks.changed'), ['pr_open']);
  assert.deepEqual(nextStates('planning', 'pr_open', 'owner.deploy_staging'), []);
});

test('XState reads the table: move picks the observed outcome', () => {
  assert.equal(move('change', 'working', 'agent.finished', 'pr_open'), 'pr_open');
  assert.equal(move('change', 'working', 'agent.finished', 'failed'), 'failed');
  assert.equal(move('change', 'working', 'agent.finished'), null); // ambiguous without an outcome
  assert.equal(move('change', 'backlog', 'agent.finished', 'pr_open'), null);
  assert.equal(move('change', 'prod_queued', 'train.skipped'), 'prod_skipped');
  assert.equal(move('change', 'nonsense', 'owner.close'), null);
});

test('checkMove: listed moves pass, unlisted are refused with a reason', () => {
  assert.equal(checkMove('change', 'queued', 'working').ok, true);
  assert.equal(checkMove('change', 'closed', 'merged').ok, false);
  assert.equal(checkMove('change', 'working', 'working').ok, true);
  assert.equal(checkMove('change', null, 'queued').ok, true);
  assert.equal(checkMove('change', null, 'merged').ok, false);
  assert.equal(checkMove('change', 'pr_open', 'merged', 'pr.merged').ok, true);
  assert.equal(checkMove('change', 'pr_open', 'merged', 'owner.close').ok, false);
  assert.equal(checkMove('change', 'pr_open', 'merged', 'update').ok, true); // an operation name, not an event: judged by the pair
  assert.equal(checkMove('change', 'bogus', 'merged').ok, false);
});

test('unknown state needs the owner; asks come from the table', () => {
  assert.equal(askFor('bogus'), 'unknown');
  assert.equal(askFor('preview_ready'), 'preview');
  assert.equal(askFor('working'), null);
});

test('diagram is Mermaid and shows deadlines', () => {
  const d = lifecycleMermaid();
  assert.match(d, /^stateDiagram-v2/);
  assert.match(d, /prod_queued --> merged: pr.merged/);
  assert.match(d, /deadline_checks/);
});

import { failureSteps } from './lifecycle.js';
test('failure rules (#470): unknown -> find out, prod deploy -> retry/deploy after, send back only for own code or checks', () => {
  assert.deepEqual(failureSteps({ where: 'task', category: 'unknown' }), ['find_out']);
  assert.deepEqual(failureSteps({ where: 'prod_deploy', category: null }), ['find_out']);
  assert.deepEqual(failureSteps({ where: 'prod_deploy', category: 'infra' }), ['retry_deploy', 'deploy_after']);
  assert.deepEqual(failureSteps({ where: 'task', category: 'code' }), ['send_back']);
  assert.deepEqual(failureSteps({ where: 'task', category: 'conflict' }), ['send_back']);
  assert.deepEqual(failureSteps({ where: 'task', category: 'infra' }), ['retry_checks']);
  // #527: once read and still unknown, never a dead end.
  assert.deepEqual(failureSteps({ where: 'task', category: 'unknown', diagnosed: true }), ['send_back', 'retry_checks']);
  assert.deepEqual(failureSteps({ where: 'prod_deploy', category: 'unknown', diagnosed: true }), ['retry_deploy', 'deploy_after']);
});
