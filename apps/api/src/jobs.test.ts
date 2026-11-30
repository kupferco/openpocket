import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, memoryJobStore, runJobs } from './jobs.js';

const at = (t: number) => ({ now: () => t });

test('two runners never claim the same job', async () => {
  const s = memoryJobStore();
  await s.enqueue({ kind: 'k', runAt: 0 });
  const [a, b] = await Promise.all([s.claim(1, 1000, 10), s.claim(1, 1000, 10)]);
  assert.equal(a!.length + b!.length, 1);
  let ran = 0;
  await runJobs(s, { k: async () => { ran++; } }, at(2));
  assert.equal(ran, 0); // leased
});

test('a crashed runner: the lease expires and the job runs again', async () => {
  const s = memoryJobStore();
  await s.enqueue({ kind: 'k', runAt: 0 });
  await s.claim(1, 1000, 10); // runner dies here
  let ran = 0;
  assert.equal(await runJobs(s, { k: async () => { ran++; } }, at(1500)), 1);
  assert.equal(ran, 1);
  assert.equal(s.all.length, 0);
});

test('failures back off exponentially, then give up', async () => {
  const s = memoryJobStore();
  await s.enqueue({ kind: 'k', runAt: 0 });
  let t = 0;
  let ran = 0;
  const h = { k: async () => { ran++; throw new Error('boom'); } };
  await runJobs(s, h, { now: () => t, maxAttempts: 3 });
  assert.equal(s.all[0]!.runAt, backoffMs(1));
  assert.equal(await runJobs(s, h, { now: () => t, maxAttempts: 3 }), 0);
  assert.equal(ran, 1); // not due yet
  t = backoffMs(1);
  await runJobs(s, h, { now: () => t, maxAttempts: 3 });
  assert.equal(s.all[0]!.runAt, t + backoffMs(2));
  t += backoffMs(2);
  await runJobs(s, h, { now: () => t, maxAttempts: 3 });
  assert.equal(s.all[0]!.status, 'failed');
  assert.equal(s.all[0]!.lastError, 'boom');
  t += 10 ** 9;
  await runJobs(s, h, { now: () => t, maxAttempts: 3 });
  assert.equal(ran, 3);
  assert.ok(backoffMs(100) <= 15 * 60_000);
});

test('enqueue with a dedupe key reschedules instead of duplicating', async () => {
  const s = memoryJobStore();
  await s.enqueue({ kind: 'k', runAt: 100, dedupeKey: 'x' });
  await s.enqueue({ kind: 'k', runAt: 500, dedupeKey: 'x' });
  assert.equal(s.all.length, 1);
  assert.equal(s.all[0]!.runAt, 500);
  await s.cancel('x');
  assert.equal(s.all.length, 0);
});

test('an unknown kind fails and retries rather than being dropped', async () => {
  const s = memoryJobStore();
  await s.enqueue({ kind: 'nope', runAt: 0 });
  await runJobs(s, {}, at(0));
  assert.match(s.all[0]!.lastError!, /No handler/);
});

import { RetryLater } from './jobs.js';

test('RetryLater keeps the job, reschedules it and does not count an attempt', async () => {
  const s = memoryJobStore();
  await s.enqueue({ kind: 'k', runAt: 0 });
  for (let i = 0; i < 20; i++) {
    assert.equal(await runJobs(s, { k: async () => { throw new RetryLater(i + 1); } }, at(i)), 0);
  }
  assert.equal(s.all.length, 1);
  assert.equal(s.all[0]!.status, 'pending');
  assert.equal(s.all[0]!.attempts, 0);
  assert.equal(s.all[0]!.runAt, 20);
});
