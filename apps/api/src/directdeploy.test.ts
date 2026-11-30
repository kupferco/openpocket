import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directPlan, switchBlock, type InFlightBatch } from './directdeploy.js';
import { SETTING_DEFS, defaultSettings, parseSetting } from './settings.js';
import { boardTask, memoryTrainRepo, tickBatch, type Member, type TrainDeps, type TrainEvent } from './prodtrain.js';

const b = (id: number, phase: InFlightBatch['phase'], ...tasks: [number, boolean][]): InFlightBatch => ({ id, phase, tasks: tasks.map(([id, heavy]) => ({ id, heavy })) });

test('train_enabled is a project setting, off for every project', () => {
  const def = SETTING_DEFS.find((d) => d.key === 'train_enabled')!;
  assert.equal(def.type, 'boolean');
  assert.equal(def.default, false);
  assert.equal(defaultSettings().train_enabled, false);
  assert.equal(parseSetting('train_enabled', true), true);
  assert.equal(parseSetting('train_enabled', 'yes'), undefined);
});

test('nothing in flight: go straight away', () => {
  assert.deepEqual(directPlan({ id: 1, heavy: false }, []), { action: 'go' });
  // its own row does not count
  assert.deepEqual(directPlan({ id: 1, heavy: false }, [b(5, 'open', [1, false])]), { action: 'go' });
});

test('several approved at once go in turn', () => {
  for (const phase of ['open', 'departing', 'merging'] as const) {
    const p = directPlan({ id: 2, heavy: false }, [b(5, phase, [1, false])]);
    assert.equal(p.action, 'wait');
    assert.deepEqual((p as { ids: number[] }).ids, [1]);
  }
});

test('latest merge wins: a running code deploy is replaced', () => {
  const p = directPlan({ id: 2, heavy: false }, [b(5, 'deploying', [1, false], [3, false])]);
  assert.deepEqual(p, { action: 'supersede', batchIds: [5], ids: [1, 3] });
  assert.equal(directPlan({ id: 2, heavy: false }, [b(5, 'stalled', [1, false])]).action, 'supersede');
});

test('a database or workflow deploy is never stopped midway', () => {
  const p = directPlan({ id: 2, heavy: false }, [b(5, 'deploying', [1, true])]);
  assert.equal(p.action, 'wait');
  assert.deepEqual((p as { ids: number[] }).ids, [1]);
});

test('a database change waits for the code deploy in progress, it does not replace it', () => {
  assert.equal(directPlan({ id: 2, heavy: true }, [b(5, 'deploying', [1, false])]).action, 'wait');
});

test('a feature going out is waited for, never replaced', () => {
  assert.equal(directPlan({ id: 2, heavy: false }, [b(-7, 'merging', [1, false])]).action, 'wait');
});

test('the switch is refused while a batch is in flight or has tasks on board', () => {
  assert.equal(switchBlock([]), null);
  assert.equal(switchBlock([{ id: 1, status: 'open', members: 0 }]), null);
  assert.match(switchBlock([{ id: 1, status: 'open', members: 2 }])!, /waiting on the prod train/);
  for (const status of ['departing', 'merging', 'deploying', 'stalled']) assert.match(switchBlock([{ id: 9, status, members: 1 }])!, /in flight/);
});

// A batch of one (what direct deploy boards): window 0, so it leaves on the first look, merges once and is deploying.
test('a batch of one leaves at once through the same merge step', async () => {
  const repo = memoryTrainRepo();
  const events: TrainEvent[] = [];
  const merges: number[] = [];
  const deps: TrainDeps = {
    now: () => 1_000_000,
    checks: async (m: Member) => ({ state: 'pass', sha: m.approvedSha }),
    merge: async (m) => { merges.push(m.taskId); return { ok: true, sha: `sha${m.taskId}` }; },
    onEvents: (_b, e) => void events.push(...e),
  };
  const r = await boardTask(repo, { projectId: 1, taskId: 10, prNumber: 3, approvedSha: 'a', checksPending: false, now: 1_000_000, windowMs: 0 });
  assert.ok(r.ok);
  await tickBatch(repo, deps, (r as { batchId: number }).batchId, 'me');
  assert.deepEqual(merges, [10]);
  assert.equal((await repo.getBatch((r as { batchId: number }).batchId))!.status, 'deploying');
});

test('a train that cannot leave says why', async () => {
  const repo = memoryTrainRepo();
  const events: TrainEvent[] = [];
  const deps: TrainDeps = {
    now: () => 1_000_000, checks: async (m) => ({ state: 'pass', sha: m.approvedSha }), merge: async () => ({ ok: true, sha: 's' }),
    prodRunBusy: async () => true, onEvents: (_b, e) => void events.push(...e),
  };
  const r = await boardTask(repo, { projectId: 1, taskId: 10, prNumber: 3, approvedSha: 'a', checksPending: false, now: 1_000_000, windowMs: 0 });
  await tickBatch(repo, deps, (r as { batchId: number }).batchId, 'me');
  const e = events.find((x) => x.type === 'waiting_lock');
  assert.ok(e && e.type === 'waiting_lock');
  assert.deepEqual(e.taskIds, [10]);
  assert.match(e.reason, /running/);
});
