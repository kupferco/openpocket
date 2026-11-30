import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { runJobs, memoryJobStore } from './jobs.js';
import {
  batchHandler, boardTask, enqueueTick, finishDeploy, leaveTrain, memoryTrainRepo, rerunStalled, tickBatch,
  type CheckRead, type Member, type TrainDeps, type TrainEvent, type TrainRepo,
} from './prodtrain.js';
import { pgTrainRepo } from './repos/prodtrain.js';

const MIN = 60_000;

// Runs one scenario suite against a repo. The in-memory repo always; the real tables when TEST_DATABASE_URL is set.
function suite(name: string, make: () => Promise<{ repo: TrainRepo; project: (n: number) => Promise<number>; done?: () => Promise<void> }>) {
  const setup = async () => {
    const env = await make();
    let t = 1_000_000;
    const checks = new Map<number, CheckRead>();
    const merges: number[] = [];
    const events: TrainEvent[] = [];
    const deps: TrainDeps = {
      now: () => t,
      checks: async (m: Member) => checks.get(m.taskId) ?? { state: 'pending', sha: m.approvedSha },
      merge: async (m) => { merges.push(m.taskId); return { ok: true, sha: `sha${m.taskId}` }; },
      onEvents: (_b, e) => void events.push(...e),
    };
    return { ...env, deps, checks, merges, events, advance: (ms: number) => void (t += ms), now: () => t };
  };
  const board = (s: Awaited<ReturnType<typeof setup>>, project: number, taskId: number, pending = false, maxWaitMs?: number) =>
    boardTask(s.repo, { projectId: project, taskId, prNumber: taskId + 100, approvedSha: `h${taskId}`, checksPending: pending, now: s.now(), maxWaitMs });

  test(`${name}: requests inside the window become one train that leaves after the window`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = await board(s, p, 1);
    const b = await board(s, p, 2);
    assert.ok(a.ok && b.ok && a.batchId === b.batchId);
    let r = await tickBatch(s.repo, s.deps, (a as { batchId: number }).batchId, 'i1');
    assert.equal(r.kind, 'wait'); // soft window still open
    s.advance(11_000);
    r = await tickBatch(s.repo, s.deps, (a as { batchId: number }).batchId, 'i1');
    assert.equal(r.kind, 'wait'); // merged, now waiting for the deploy report
    assert.deepEqual(s.merges, [1, 2]);
    const batch = (await s.repo.getBatch((a as { batchId: number }).batchId))!;
    assert.equal(batch.status, 'deploying');
    assert.equal(batch.deploySha, 'sha2');
    assert.equal(batch.lockedBy, null);
    await s.done?.();
  });

  test(`${name}: a task whose checks are pending holds the train, boards when they pass`, async () => {
    const s = await setup();
    const p = await s.project(1);
    await board(s, p, 1);
    const slow = await board(s, p, 2, true);
    const id = (slow as { batchId: number }).batchId;
    s.advance(11_000);
    let r = await tickBatch(s.repo, s.deps, id, 'i1');
    assert.equal(r.kind, 'wait');
    assert.equal((await s.repo.getBatch(id))!.status, 'open');
    assert.ok(s.events.some((e) => e.type === 'held' && e.taskId === 2));
    s.advance(60_000);
    s.checks.set(2, { state: 'pass', sha: 'h2' });
    r = await tickBatch(s.repo, s.deps, id, 'i1');
    assert.deepEqual(s.merges, [1, 2]); // one train, both on it
    assert.equal((await s.repo.getBatch(id))!.status, 'deploying');
    await s.done?.();
  });

  test(`${name}: failing checks leave that task behind, the train carries on`, async () => {
    const s = await setup();
    const p = await s.project(1);
    await board(s, p, 1);
    const slow = await board(s, p, 2, true);
    const id = (slow as { batchId: number }).batchId;
    s.advance(11_000);
    s.checks.set(2, { state: 'fail', sha: 'h2', reason: 'test' });
    await tickBatch(s.repo, s.deps, id, 'i1');
    assert.deepEqual(s.merges, [1]);
    const left = s.events.find((e) => e.type === 'left');
    assert.ok(left && left.type === 'left' && left.taskId === 2 && /Checks failed \(test\)/.test(left.reason));
    await s.done?.();
  });

  test(`${name}: a new commit after approval leaves the task, a closed PR too`, async () => {
    const s = await setup();
    const p = await s.project(1);
    await board(s, p, 1);
    await board(s, p, 2, true);
    const r3 = await board(s, p, 3, true);
    s.advance(11_000);
    s.checks.set(2, { state: 'pass', sha: 'other' });
    s.checks.set(3, { state: 'closed', sha: 'h3' });
    await tickBatch(s.repo, s.deps, (r3 as { batchId: number }).batchId, 'i1');
    assert.deepEqual(s.merges, [1]);
    assert.equal(s.events.filter((e) => e.type === 'left').length, 2);
    await s.done?.();
  });

  test(`${name}: checks still running at the cap: the task stays approved and starts the next train by itself`, async () => {
    const s = await setup();
    const p = await s.project(1);
    await board(s, p, 1);
    const slow = await board(s, p, 2, true);
    const id = (slow as { batchId: number }).batchId;
    s.advance(5 * MIN + 1);
    await tickBatch(s.repo, s.deps, id, 'i1');
    assert.deepEqual(s.merges, [1]); // 2 did not go
    const carried = s.events.find((e) => e.type === 'carried');
    assert.ok(carried && carried.type === 'carried' && carried.taskId === 2);
    const nextId = (carried as { batchId: number }).batchId;
    assert.notEqual(nextId, id);
    const next = (await s.repo.getBatch(nextId))!;
    assert.equal(next.status, 'open');
    assert.equal((await s.repo.members(nextId))[0]!.state, 'waiting_checks');
    // The first train is deploying: the next one stays open until it finishes.
    s.advance(20_000);
    s.checks.set(2, { state: 'pass', sha: 'h2' });
    await tickBatch(s.repo, s.deps, nextId, 'i1');
    assert.equal((await s.repo.getBatch(nextId))!.status, 'open');
    assert.deepEqual(s.merges, [1]);
    assert.ok(await finishDeploy(s.repo, id, 'live', s.now()));
    await tickBatch(s.repo, s.deps, nextId, 'i1');
    assert.deepEqual(s.merges, [1, 2]);
    await s.done?.();
  });

  test(`${name}: a lowered cap holds the carried task's next train to the same cap; the deploy deadline is per project`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const slow = await board(s, p, 2, true, 2 * MIN);
    const id = (slow as { batchId: number }).batchId;
    s.advance(2 * MIN + 1);
    await tickBatch(s.repo, s.deps, id, 'i1');
    const carried = s.events.find((e) => e.type === 'carried') as { batchId: number } | undefined;
    assert.ok(carried);
    const next = (await s.repo.getBatch(carried.batchId))!;
    assert.equal(next.hardDeadlineAt - next.openedAt, 2 * MIN);
    // A task that passes now goes by itself on the new train, with no new approval.
    s.checks.set(2, { state: 'pass', sha: 'h2' });
    s.advance(11_000);
    await tickBatch(s.repo, { ...s.deps, deployDeadlineMs: () => 3 * MIN }, carried.batchId, 'i1');
    const b = (await s.repo.getBatch(carried.batchId))!;
    assert.equal(b.status, 'deploying');
    s.advance(3 * MIN + 1);
    await tickBatch(s.repo, { ...s.deps, deployDeadlineMs: () => 3 * MIN }, carried.batchId, 'i1');
    assert.equal((await s.repo.getBatch(carried.batchId))!.status, 'stalled');
    await s.done?.();
  });

  test(`${name}: a train with nothing ready at the cap is cancelled and its tasks carried`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const slow = await board(s, p, 1, true);
    const id = (slow as { batchId: number }).batchId;
    s.advance(5 * MIN + 1);
    const r = await tickBatch(s.repo, s.deps, id, 'i1');
    assert.equal(r.kind, 'idle');
    assert.equal((await s.repo.getBatch(id))!.status, 'cancelled');
    assert.deepEqual(s.merges, []);
    assert.equal((await s.repo.nonFinal()).length, 1); // the new train
    await s.done?.();
  });

  test(`${name}: smart wait switched off refuses a task with pending checks`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const r = await board(s, p, 1, true, 0);
    assert.equal(r.ok, false);
    await s.done?.();
  });

  test(`${name}: one open and one in-flight train per project, projects are independent, a task rides one train`, async () => {
    const s = await setup();
    const p1 = await s.project(1);
    const p2 = await s.project(2);
    const a = (await board(s, p1, 1)) as { batchId: number };
    assert.equal((await board(s, p1, 1)).ok, false);
    const b = (await board(s, p2, 5)) as { batchId: number };
    assert.notEqual(a.batchId, b.batchId);
    s.advance(11_000);
    await tickBatch(s.repo, s.deps, a.batchId, 'i1');
    await tickBatch(s.repo, s.deps, b.batchId, 'i1');
    assert.equal((await s.repo.getBatch(b.batchId))!.status, 'deploying'); // not blocked by project 1
    // A second train on p1 waits behind the one in flight.
    const c = (await board(s, p1, 2)) as { batchId: number };
    s.advance(11_000);
    const r = await tickBatch(s.repo, s.deps, c.batchId, 'i1');
    assert.equal(r.kind, 'wait');
    assert.equal((await s.repo.getBatch(c.batchId))!.status, 'open');
    assert.equal(await s.repo.transition(c.batchId, ['open'], 'merging'), 'blocked');
    await s.done?.();
  });

  test(`${name}: a conflict skips that task and the rest merge`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = (await board(s, p, 1)) as { batchId: number };
    await board(s, p, 2);
    s.advance(11_000);
    s.deps.merge = async (m) => (m.taskId === 1 ? { ok: false, reason: 'Has merge conflicts with main' } : { ok: true, sha: 'x' });
    await tickBatch(s.repo, s.deps, a.batchId, 'i1');
    assert.ok(s.events.some((e) => e.type === 'skipped' && e.taskId === 1));
    assert.equal((await s.repo.getBatch(a.batchId))!.deploySha, 'x');
    await s.done?.();
  });

  test(`${name}: nothing merged cancels the train`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = (await board(s, p, 1)) as { batchId: number };
    s.advance(11_000);
    s.deps.merge = async () => ({ ok: false, reason: 'no' });
    const r = await tickBatch(s.repo, s.deps, a.batchId, 'i1');
    assert.deepEqual(r.kind === 'idle' && r.status, 'cancelled');
    await s.done?.();
  });

  test(`${name}: taking the last task off cancels the train`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = (await board(s, p, 1)) as { batchId: number };
    assert.equal(await leaveTrain(s.repo, 1, s.now()), true);
    assert.equal((await s.repo.getBatch(a.batchId))!.status, 'cancelled');
    assert.equal(await leaveTrain(s.repo, 1, s.now()), false);
    await s.done?.();
  });

  test(`${name}: a crash mid-merge resumes with the lease expired and merges each PR once`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = (await board(s, p, 1)) as { batchId: number };
    await board(s, p, 2);
    s.advance(11_000);
    let first = true;
    s.deps.merge = async (m) => {
      if (m.taskId === 2 && first) { first = false; throw new Error('instance died'); }
      s.merges.push(m.taskId);
      return { ok: true, sha: `sha${m.taskId}` };
    };
    await assert.rejects(tickBatch(s.repo, s.deps, a.batchId, 'i1'), /instance died/);
    // The dead instance's lease would still be held; here finally released it. Simulate a real death:
    assert.equal((await s.repo.getBatch(a.batchId))!.status, 'merging');
    assert.equal(await s.repo.claim(a.batchId, 'dead', s.now(), 60_000) !== null, true);
    assert.deepEqual(await tickBatch(s.repo, s.deps, a.batchId, 'i2'), { kind: 'not_mine' });
    s.advance(61_000);
    await tickBatch(s.repo, s.deps, a.batchId, 'i2');
    assert.deepEqual(s.merges, [1, 2]); // 1 merged once, 2 after the restart
    assert.equal((await s.repo.getBatch(a.batchId))!.status, 'deploying');
    await s.done?.();
  });

  test(`${name}: two instances at once: one acts, the other's job retries and is never done`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = (await board(s, p, 1)) as { batchId: number };
    s.advance(11_000);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    s.deps.merge = async (m) => { await gate; s.merges.push(m.taskId); return { ok: true, sha: 'x' }; };
    const one = tickBatch(s.repo, s.deps, a.batchId, 'i1');
    await new Promise((r) => setTimeout(r, 50));
    const store = memoryJobStore();
    await enqueueTick(store, a.batchId, s.now());
    const ok = await runJobs(store, { 'prod.batch': batchHandler(s.repo, s.deps, 'i2') }, { now: s.now });
    assert.equal(ok, 0);
    assert.equal(store.all.filter((j) => j.status === 'pending').length, 1); // kept, not done
    release();
    await one;
    assert.deepEqual(s.merges, [1]);
    await s.done?.();
  });

  test(`${name}: deploy report deadline stalls the batch, keeps the lock, rerun and live release it`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = (await board(s, p, 1)) as { batchId: number };
    s.advance(11_000);
    await tickBatch(s.repo, s.deps, a.batchId, 'i1');
    s.advance(19 * MIN);
    assert.equal((await tickBatch(s.repo, s.deps, a.batchId, 'i1')).kind, 'wait');
    s.advance(2 * MIN);
    const r = await tickBatch(s.repo, s.deps, a.batchId, 'i1');
    assert.deepEqual(r.kind === 'idle' && r.status, 'stalled');
    assert.ok(s.events.some((e) => e.type === 'stalled'));
    const b = (await board(s, p, 2)) as { batchId: number };
    s.advance(11_000);
    await tickBatch(s.repo, s.deps, b.batchId, 'i1');
    assert.equal((await s.repo.getBatch(b.batchId))!.status, 'open'); // lock kept
    assert.ok(await rerunStalled(s.repo, a.batchId, s.now()));
    assert.equal((await s.repo.getBatch(a.batchId))!.status, 'deploying');
    assert.ok(await finishDeploy(s.repo, a.batchId, 'live', s.now()));
    await tickBatch(s.repo, s.deps, b.batchId, 'i1');
    assert.equal((await s.repo.getBatch(b.batchId))!.status, 'deploying');
    await s.done?.();
  });

  test(`${name}: a prod run in progress on GitHub blocks departure`, async () => {
    const s = await setup();
    const p = await s.project(1);
    const a = (await board(s, p, 1)) as { batchId: number };
    s.advance(11_000);
    s.deps.prodRunBusy = async () => true;
    assert.equal((await tickBatch(s.repo, s.deps, a.batchId, 'i1')).kind, 'wait');
    assert.equal((await s.repo.getBatch(a.batchId))!.status, 'open');
    s.deps.prodRunBusy = async () => false;
    await tickBatch(s.repo, s.deps, a.batchId, 'i1');
    assert.equal((await s.repo.getBatch(a.batchId))!.status, 'deploying');
    await s.done?.();
  });
}

// The durable path: the prod.batch job (run by any instance) merges in the order the async `order` dep picks.
test('memory: the job merges in the order an async order dep picks, and the deploy report finishes the batch', async () => {
  const repo = memoryTrainRepo();
  const store = memoryJobStore();
  const merges: number[] = [];
  let t = 1_000_000;
  const deps: TrainDeps = {
    now: () => t,
    checks: async (m) => ({ state: 'pass', sha: m.approvedSha }),
    merge: async (m) => { merges.push(m.taskId); return { ok: true, sha: `sha${m.taskId}` }; },
    order: async (ms) => [...ms].reverse(),
  };
  const a = await boardTask(repo, { projectId: 1, taskId: 1, prNumber: 101, approvedSha: 'h1', checksPending: false, now: t });
  await boardTask(repo, { projectId: 1, taskId: 2, prNumber: 102, approvedSha: 'h2', checksPending: false, now: t });
  assert.ok(a.ok);
  await enqueueTick(store, a.batchId, t + 10_000);
  // Instance B has the lease: the job is retried later, never done.
  await repo.claim(a.batchId, 'B', t + 10_000, 60_000);
  t += 10_000;
  assert.equal(await runJobs(store, { 'prod.batch': batchHandler(repo, deps, 'A') }, { now: () => t }), 0);
  assert.equal(store.all.length, 1);
  await repo.release(a.batchId, 'B');
  t += 20_000;
  await runJobs(store, { 'prod.batch': batchHandler(repo, deps, 'A') }, { now: () => t });
  assert.deepEqual(merges, [2, 1]);
  assert.equal((await repo.getBatch(a.batchId))!.status, 'deploying');
  assert.equal(await finishDeploy(repo, a.batchId, 'live', t), true);
  assert.equal((await repo.getBatch(a.batchId))!.status, 'done');
});

suite('memory', async () => {
  return { repo: memoryTrainRepo(), project: async (k) => k };
});

const url = process.env.TEST_DATABASE_URL;
if (url) {
  suite('postgres', async () => {
    const pool = new pg.Pool({ connectionString: url, max: 4 });
    await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    const ids: number[] = [];
    return {
      repo: pgTrainRepo(pool),
      project: async (k) => {
        const { rows } = await pool.query(
          `INSERT INTO projects (slug, name, repo_owner, repo_name) VALUES ($1, $1, 'o', $1) RETURNING id`,
          [`train-test-${Date.now()}-${Math.random().toString(36).slice(2)}-${k}`]);
        ids.push(Number(rows[0].id));
        return Number(rows[0].id);
      },
      done: async () => { await pool.query('DELETE FROM projects WHERE id = ANY($1)', [ids]); await pool.end(); },
    };
  });
} else {
  test('postgres: prod train tables (skipped, TEST_DATABASE_URL not set)', { skip: true }, () => {});
}
