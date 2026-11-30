import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BATCH_INFO, BATCH_ROWS, BATCH_STATES, IN_FLIGHT_STATES, FINAL_STATES, MEMBER_ROWS, MEMBER_STATES, batchMoveAllowed, memberMoveAllowed, guardsFor, trainMermaid } from './trainlifecycle.js';
import { IN_FLIGHT, FINAL, LIVE_MEMBER } from './prodtrain.js';
import { DEADLINE_KEYS } from './settings.js';

test('prodtrain reads its state lists from the table', () => {
  assert.deepEqual(IN_FLIGHT, ['departing', 'merging', 'deploying', 'stalled']);
  assert.deepEqual(FINAL, ['done', 'failed', 'cancelled']);
  assert.deepEqual(LIVE_MEMBER, ['boarding', 'waiting_checks', 'ready']);
  assert.deepEqual(IN_FLIGHT_STATES, IN_FLIGHT);
  assert.deepEqual(FINAL_STATES, FINAL);
});

test('the in-flight statuses are the ones the database lock names', () => {
  const sql = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');
  const idx = sql.match(/prod_batches_one_inflight[^;]*;/s)?.[0] ?? '';
  for (const s of IN_FLIGHT_STATES) assert.ok(idx.includes(`'${s}'`), s);
});

test('every working state has a deadline from the settings; final and owner states have none', () => {
  for (const s of BATCH_STATES) {
    const i = BATCH_INFO[s];
    if (i.final || i.owner) assert.equal(i.deadline, null, s);
    else assert.ok(i.deadline && (DEADLINE_KEYS as readonly string[]).includes(i.deadline), s);
  }
});

test('rows name known states, nothing leaves a final state, and the real moves are all listed', () => {
  for (const x of BATCH_ROWS) { assert.ok(BATCH_STATES.includes(x.from)); assert.ok(BATCH_STATES.includes(x.to)); assert.equal(BATCH_INFO[x.from].final, false, `${x.from} is final`); }
  const used: [string, string][] = [['open', 'departing'], ['open', 'cancelled'], ['departing', 'cancelled'], ['departing', 'merging'], ['merging', 'cancelled'], ['merging', 'deploying'], ['deploying', 'stalled'], ['deploying', 'done'], ['deploying', 'failed'], ['stalled', 'done'], ['stalled', 'failed'], ['stalled', 'deploying']];
  for (const [a, b] of used) assert.ok(batchMoveAllowed(a, b), `${a} -> ${b}`);
  assert.equal(batchMoveAllowed('done', 'open'), false);
  assert.equal(batchMoveAllowed('open', 'merging'), false);
});

test('departing is guarded by the project lock and an idle prod run', () => {
  assert.ok(guardsFor('open', 'departing').includes('project_lock_free'));
  assert.ok(guardsFor('open', 'departing').includes('prod_run_idle'));
  assert.ok(guardsFor('departing', 'building').includes('not_heavy_mix'));
});

test('member moves: a task never comes back from merged, skipped or left', () => {
  for (const x of MEMBER_ROWS) assert.ok(MEMBER_STATES.includes(x.from) && MEMBER_STATES.includes(x.to));
  assert.equal(memberMoveAllowed('waiting_checks', 'ready'), true);
  assert.equal(memberMoveAllowed('merged', 'boarding'), false);
  assert.equal(memberMoveAllowed('left', 'ready'), false);
});

test('the merge queue states of #369 are planned and bounded by deadlines', () => {
  for (const s of ['building', 'checking', 'bisecting', 'fast_forwarding'] as const) { assert.equal(BATCH_INFO[s].planned, true); assert.ok(BATCH_INFO[s].deadline); }
  assert.match(trainMermaid(), /checking --> fast_forwarding/);
});
