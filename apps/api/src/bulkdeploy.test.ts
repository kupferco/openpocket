import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryCodeStore } from './codes.js';
import { confirmAction } from './service.js';
import { planBulk, bulkKey, type BulkCandidate } from './bulkdeploy.js';
import type { Project } from './repos/projects.js';

const cand = (id: number, o: Partial<BulkCandidate> = {}): BulkCandidate => ({
  id, title: `Task ${id}`, projectId: 1, state: 'preview_ready', runActive: false, prNumber: id + 100, prOpen: true, headSha: `sha${id}`, checksFailed: [], checksPending: [], ...o,
});

test('bulk deploy skips tasks that cannot deploy and says why', () => {
  const plan = planBulk([
    cand(1),
    cand(2, { checksFailed: ['unit'] }),
    cand(3, { checksPending: ['build'] }),
    cand(4, { prNumber: null, prOpen: false }),
    cand(5, { runActive: true, state: 'working' }),
    cand(6, { state: 'merged' }),
    cand(7),
    cand(7),
  ]);
  assert.deepEqual(plan.eligible.map((c) => c.id), [1, 7]);
  const why = Object.fromEntries(plan.skipped.map((s) => [s.id, s.reason]));
  assert.match(why[2]!, /checks are failing \(unit\)/);
  assert.match(why[3]!, /still running/);
  assert.match(why[4]!, /no open pull request/);
  assert.match(why[5]!, /still working/);
  assert.match(why[6]!, /already in production/);
});

test('forcing lets failing checks through but never a missing pull request', () => {
  const plan = planBulk([cand(1, { checksFailed: ['unit'] }), cand(2, { prOpen: false })], true);
  assert.deepEqual(plan.eligible.map((c) => c.id), [1]);
});

test('one code covers the whole selection and works once', async () => {
  const plan = planBulk([cand(1), cand(2), cand(3)]);
  const key = bulkKey(1, plan.eligible);
  const store = memoryCodeStore();
  const project = { id: 1, name: 'Shop', enhancedSecurity: false } as Project;
  const what = { subject: { project: 'Shop', taskId: 1, taskTitle: '3 tasks' }, body: 'Approve' };
  const first = await confirmAction(project, key, undefined, what, 'deploy', 'nothing was deployed.', store);
  assert.ok(!first.ok && first.ask);
  const code = /code (\d) (\d) (\d) (\d)/.exec((first as { line: string }).line)!.slice(1).join('');
  assert.deepEqual(await confirmAction(project, key, code, what, 'deploy', 'nothing was deployed.', store), { ok: true });
  // The key follows the selection: another set or another commit needs its own code.
  assert.notEqual(key, bulkKey(1, plan.eligible.slice(1)));
  assert.notEqual(key, bulkKey(1, [{ id: 1, headSha: 'new' }, ...plan.eligible.slice(1)]));
  assert.equal(key, bulkKey(1, [...plan.eligible].reverse()));
});

test('database and workflow tasks are left for one-by-one, even when forced', () => {
  const list = [cand(1, { kind: 'review' }), cand(2, { kind: 'database' }), cand(3, { kind: 'preview', kindAlso: ['workflow'] }), cand(4, { kind: 'workflow' })];
  for (const force of [false, true]) {
    const plan = planBulk(list, force);
    assert.deepEqual(plan.eligible.map((c) => c.id), [1]);
    assert.match(plan.skipped.find((s) => s.id === 2)!.reason, /one by one/);
  }
});

test('a planning task, with or without change tasks made from it, can be merged in a batch', async () => {
  const { planBulk } = await import('./bulkdeploy.js');
  const base = { projectId: 1, state: 'pr_open', runActive: false, prNumber: 5, prOpen: true, headSha: 'a', checksFailed: [], checksPending: [], kind: 'planning' as const };
  const plan = planBulk([{ ...base, id: 246, title: 'Plan A' }, { ...base, id: 252, title: 'Plan B', prNumber: 6 }]);
  assert.deepEqual(plan.eligible.map((c) => c.id), [246, 252]);
  assert.equal(plan.skipped.length, 0);
});
