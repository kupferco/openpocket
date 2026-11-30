import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processBatch, type BatchTask, type ChecksVerdict } from './batch.js';
import { memoryTrainRepo, boardTask, tickBatch, type CheckRead, type Member, type TrainDeps } from './prodtrain.js';

const task: BatchTask = { id: 1, title: 't', prNumber: 101, force: false };
const run = (verdict: ChecksVerdict, update: 'current' | 'updated' = 'current') => {
  const merges: number[] = [];
  return processBatch([task], {
    updateBranch: async () => ({ result: update }),
    checks: async () => verdict,
    merge: async (t) => { merges.push(t.id); return { ok: true, message: '', sha: 's' }; },
  }).then((r) => ({ r, merges }));
};

test('checks passed after waiting: merges', async () => {
  const { r, merges } = await run({ ok: true });
  assert.deepEqual(merges, [1]);
  assert.equal(r.merged.length, 1);
});

test('checks still running at the cap: deferred, not skipped, nothing merged', async () => {
  const { r, merges } = await run({ ok: false, kind: 'pending', reason: 'checks are still running (Preview)' });
  assert.equal(r.deferred.length, 1);
  assert.equal(r.skipped.length, 0);
  assert.deepEqual(merges, []);
});

test('checks fail: skipped with the real reason', async () => {
  const { r } = await run({ ok: false, reason: 'Preview · build' });
  assert.equal(r.skipped[0]!.reason, 'Preview · build');
  assert.equal(r.deferred.length, 0);
});

test('tree changed while waiting: skipped as changed (approval asked again)', async () => {
  const { r, merges } = await run({ ok: false, kind: 'changed', reason: 'a new commit' });
  assert.equal(r.skipped[0]!.kind, 'changed');
  assert.deepEqual(merges, []);
});

test('train: a deferred member moves to a new train waiting for checks and merges there once they pass', async () => {
  const repo = memoryTrainRepo();
  let t = 1_000_000;
  const checks = new Map<number, CheckRead>();
  let defer = true;
  const merges: number[] = [];
  const events: string[] = [];
  const deps: TrainDeps = {
    now: () => t,
    checks: async (m: Member) => checks.get(m.taskId) ?? { state: 'pending', sha: m.approvedSha },
    merge: async (m) => {
      if (defer) return { ok: false, reason: 'checks are still running', defer: true };
      merges.push(m.taskId);
      return { ok: true, sha: 'sha' };
    },
    onEvents: (_b, e) => void events.push(...e.map((x) => x.type)),
  };
  const r = await boardTask(repo, { projectId: 1, taskId: 1, prNumber: 101, approvedSha: 'h1', checksPending: false, now: t });
  assert.ok(r.ok);
  const first = (r as { batchId: number }).batchId;
  t += 11_000;
  await tickBatch(repo, deps, first, 'i1');
  assert.ok(events.includes('carried'));
  assert.ok(!events.includes('skipped') && !events.includes('left'));
  const live = (await repo.liveMembers()).find((m) => m.taskId === 1)!;
  assert.notEqual(live.batchId, first);
  assert.equal(live.state, 'waiting_checks');
  // checks pass: it is ready and merges on the next train
  defer = false;
  checks.set(1, { state: 'pass', sha: 'h1' });
  t += 20_000;
  await tickBatch(repo, deps, live.batchId, 'i1');
  t += 60_000;
  await tickBatch(repo, deps, live.batchId, 'i1');
  assert.deepEqual(merges, [1]);
});

import { waitForRunToAppear, RUN_APPEARS_MS } from './batch.js';
test('after our own branch update an empty run list is waited out, not read as a pass (OP #628)', () => {
  assert.equal(waitForRunToAppear(true, 0, 0), true);
  assert.equal(waitForRunToAppear(true, 0, RUN_APPEARS_MS), false);
  assert.equal(waitForRunToAppear(true, 2, 0), false);
  assert.equal(waitForRunToAppear(false, 0, 0), false);
});
