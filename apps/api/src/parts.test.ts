import test from 'node:test';
import assert from 'node:assert/strict';
import { partsOf, substateOf } from './parts.js';

test('parts: kind flags, several at once, plan folds task_type in', () => {
  assert.deepEqual(partsOf({ kind: 'database', kindAlso: ['preview'], taskType: 'change' }), { database: true, code: true, workflow: false, review: false, plan: false });
  assert.equal(partsOf({ kind: null, kindAlso: null, taskType: 'planning' }).plan, true);
  assert.equal(partsOf({ kind: 'planning', kindAlso: [], taskType: 'change' }).plan, true);
  assert.deepEqual(partsOf({ kind: null, kindAlso: null, taskType: 'change' }), { database: false, code: false, workflow: false, review: false, plan: false });
});

const base = { state: 'pr_open', prodState: null, checks: 'passed', previewDeploy: 'ready', conflicts: false, runActive: false, manual: false };
test('substate: where inside the stage the task is', () => {
  assert.equal(substateOf(base), 'ready');
  assert.equal(substateOf({ ...base, checks: 'running' }), 'checks_running');
  assert.equal(substateOf({ ...base, checks: 'failed' }), 'checks_failed');
  assert.equal(substateOf({ ...base, conflicts: true }), 'conflict');
  assert.equal(substateOf({ ...base, previewDeploy: 'running' }), 'preview_building');
  assert.equal(substateOf({ ...base, manual: true }), 'manual_step');
  assert.equal(substateOf({ ...base, state: 'merged', prodState: 'failed' }), 'failed');
  assert.equal(substateOf({ ...base, state: 'working', runActive: true }), 'running');
  assert.equal(substateOf({ ...base, state: 'closed' }), null);
});
