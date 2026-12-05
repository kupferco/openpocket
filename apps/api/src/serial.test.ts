import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoWait, briefSaysExclusive, isActive, isOpen, mergeDeps, tooManyFiles, type Peer } from './serial.js';
import { planningRules } from './plan.js';

const peer = (o: Partial<Peer> & { id: number }): Peer => ({ state: 'working', kind: 'preview', kindAlso: [], exclusive: false, ...o });
const me = (o: Partial<{ kind: 'preview' | 'database' | 'workflow' | 'planning' | 'review'; kindAlso: ('database' | 'workflow')[]; exclusive: boolean }> = {}) => ({ id: 9, kind: 'preview' as const, kindAlso: [], exclusive: false, ...o });

test('runs preview, review and planning tasks in parallel', () => {
    const peers = [peer({ id: 1 }), peer({ id: 2, kind: 'review' }), peer({ id: 3, kind: 'database' })];
    for (const kind of ['preview', 'review', 'planning'] as const) assert.deepEqual(autoWait(me({ kind }), peers).deps, []);
  });
test('makes a database task wait for the previous database or workflow one', () => {
    const w = autoWait(me({ kind: 'database' }), [peer({ id: 3, kind: 'workflow' }), peer({ id: 4, kind: 'preview' })]);
    assert.deepEqual(w.deps, [{ taskId: 3, criterion: 'after_live', auto: true }]);
    assert.equal(w.reason, 'Waits for OP-3 because database changes run one at a time.');
  });
test('counts a heavy kind that is only "also"', () => {
    assert.equal(autoWait(me({ kind: 'preview', kindAlso: ['workflow'] }), [peer({ id: 3, kind: 'workflow' })]).deps.length, 1);
  });
test('does not wait for a task that is Live, closed or archived', () => {
    const peers = [peer({ id: 1, kind: 'database', state: 'merged', prodState: 'live' }), peer({ id: 2, kind: 'database', state: 'closed' }), peer({ id: 3, kind: 'database', archived: true }), peer({ id: 4, kind: 'database', state: 'backlog' })];
    assert.deepEqual(autoWait(me({ kind: 'database' }), peers).deps, []);
    assert.equal(isOpen(peer({ id: 5, state: 'merged', prodState: 'deploying' })), true);
  });
test('an exclusive task waits for every other open task; planning ones are skipped', () => {
    const w = autoWait(me({ exclusive: true }), [peer({ id: 1 }), peer({ id: 2, kind: 'planning' }), peer({ id: 3, kind: 'review' }), peer({ id: 4, state: 'pr_open' })]);
    assert.deepEqual(w.deps.map((d) => d.taskId), [1, 3]);
  });
test('everything waits for a running exclusive task', () => {
    const w = autoWait(me(), [peer({ id: 1, exclusive: true })]);
    assert.deepEqual(w.deps, [{ taskId: 1, criterion: 'after_live', auto: true }]);
    assert.equal(w.reason, 'Waits for OP-1 because it is a big rename or move running alone.');
  });
test('keeps the owner\'s dependencies and adds no duplicate', () => {
    assert.deepEqual(mergeDeps([{ taskId: 3, criterion: 'after_ready' }], [{ taskId: 3, criterion: 'after_live', auto: true }, { taskId: 4, criterion: 'after_live', auto: true }]).map((d) => d.taskId), [3, 4]);
  });
test('flags rename, move and reformat briefs and more than 40 files', () => {
    assert.equal(briefSaysExclusive('Rename the app everywhere'), true);
    assert.equal(briefSaysExclusive('Move all files into packages/'), true);
    assert.equal(briefSaysExclusive('Reformat the code with prettier'), true);
    assert.equal(briefSaysExclusive('Add a delete button to the card'), false);
    assert.equal(tooManyFiles(41), true);
    assert.equal(tooManyFiles(40), false);
  });
test('planning sessions read the other open plans first', () => {
    assert.ok(planningRules('docs/plans/x.md').includes('read the other open plans'));
  });

test('backlog, never-started, Needs-action and not-ready Awaiting tasks are not waited for', () => {
    const peers = [peer({ id: 1, kind: 'database', state: 'backlog' }), peer({ id: 2, kind: 'database', state: 'pr_open' }), peer({ id: 3, kind: 'database', state: 'awaiting' }), peer({ id: 4, exclusive: true, state: 'preview_ready' }), peer({ id: 5, exclusive: true, state: 'stopped' })];
    assert.deepEqual(autoWait(me({ kind: 'database' }), peers).deps, []);
    assert.deepEqual(autoWait(me(), peers).deps, []);
    assert.equal(isActive(peer({ id: 6, state: 'awaiting', ready: true })), true);
    assert.equal(isActive(peer({ id: 7, state: 'working' })), true);
  });
test('an ordinary task waits only for a running exclusive task, one line', () => {
    const w = autoWait(me(), [peer({ id: 1 }), peer({ id: 2, exclusive: true, state: 'pr_open' }), peer({ id: 3, exclusive: true }), peer({ id: 4, exclusive: true })]);
    assert.deepEqual(w.deps.map((d) => d.taskId), [3]);
  });
test('a database task waits for the one heavy task in progress, not all', () => {
    const w = autoWait(me({ kind: 'database' }), [peer({ id: 1, kind: 'workflow', state: 'pr_open' }), peer({ id: 2, kind: 'database' }), peer({ id: 3, kind: 'workflow' })]);
    assert.deepEqual(w.deps.map((d) => d.taskId), [2]);
  });
test('more than 3 automatic waits add none and say so', () => {
    const peers = [1, 2, 3, 4].map((id) => peer({ id }));
    const w = autoWait(me({ exclusive: true }), peers);
    assert.deepEqual(w.deps, []);
    assert.ok(w.notice!.includes('no waits were added'));
    assert.equal(autoWait(me({ exclusive: true }), peers.slice(0, 3)).deps.length, 3);
  });
