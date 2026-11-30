import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_RUN_MS, RETRY_WAIT_MS, START_FAILED, judgeDispatch, watchDispatch, type PendingDispatch, type WatchDeps } from './dispatchwatch.js';
import { runIsStale } from './runstate.js';
import type { Run } from './github.js';

const T0 = Date.parse('2026-11-11T20:29:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const run = (over: Partial<Run> & { id: number }): Run => ({ url: `https://github.com/o/r/actions/runs/${over.id}`, status: 'completed', conclusion: 'success', startedAt: iso(T0 - 600_000), createdAt: iso(T0 - 600_000), ...over });
const pending = (over: Partial<PendingDispatch> = {}): PendingDispatch => ({ kind: 'run', workflow: 'openpocket.yml', ref: 'main', inputs: {}, at: iso(T0), attempts: 0, requestIds: [7], ...over });

// A fake GitHub that returns whatever runs exist; the watcher must only accept one made after the dispatch.
function world(runs: () => Run[]) {
  const log = { saved: [] as (PendingDispatch | null)[], linked: [] as Run[], failed: [] as string[], redispatched: 0 };
  let redispatchError: Error | null = null;
  const deps = (now: number): WatchDeps => ({
    find: async (p) => runs().filter((r) => new Date(r.createdAt).getTime() >= new Date(p.at).getTime() - 5000).at(-1) ?? null,
    redispatch: async () => {
      if (redispatchError) throw redispatchError;
      log.redispatched++;
    },
    save: async (p) => void log.saved.push(p),
    linked: async (_p, r) => void log.linked.push(r),
    failed: async (_p, why) => void log.failed.push(why),
    now,
  });
  return { log, deps, failRedispatch: (e: Error) => (redispatchError = e) };
}

// The three starting states of the bug: an old finished run exists, the follow-up's run is not there yet.
for (const [name, old] of [
  ['a merge-conflict task (old failed run)', run({ id: 1, conclusion: 'failure' })],
  ['a Ready task awaiting deploy approval (old successful run)', run({ id: 2, conclusion: 'success' })],
  ['a paused task (old cancelled run)', run({ id: 3, conclusion: 'cancelled' })],
] as const) {
  test(`follow-up on ${name}: the old run is never linked, the new one is`, async () => {
    const runs = [old];
    const w = world(() => runs);
    assert.equal(await watchDispatch(pending(), w.deps(T0 + 30_000)), 'wait');
    assert.equal(w.log.linked.length, 0, 'must not be marked ran against the old run');
    runs.push(run({ id: 99, status: 'in_progress', conclusion: null, createdAt: iso(T0 + 3000) }));
    assert.equal(await watchDispatch(pending(), w.deps(T0 + 40_000)), 'linked');
    assert.equal(w.log.linked[0]!.id, 99);
    assert.equal(w.log.saved.at(-1), null);
  });
}

test('follow-up on a running task starts after the current run: its own run is the one linked', async () => {
  const current = run({ id: 10, status: 'in_progress', conclusion: null, createdAt: iso(T0 - 60_000) });
  const runs = [current];
  const w = world(() => runs);
  // Dispatched when the current run finished; the current run (older) is not it.
  assert.equal(await watchDispatch(pending({ at: iso(T0) }), w.deps(T0 + 10_000)), 'wait');
  runs.push(run({ id: 11, status: 'queued', conclusion: null, createdAt: iso(T0 + 2000) }));
  assert.equal(await watchDispatch(pending({ at: iso(T0) }), w.deps(T0 + 20_000)), 'linked');
  assert.equal(w.log.linked[0]!.id, 11);
});

test('no run within 2 minutes: dispatched again once, then reported as not started', async () => {
  const w = world(() => [run({ id: 1 })]);
  assert.equal(await watchDispatch(pending(), w.deps(T0 + NO_RUN_MS - 1000)), 'wait');
  assert.equal(await watchDispatch(pending(), w.deps(T0 + NO_RUN_MS + 1000)), 'retry');
  assert.equal(w.log.redispatched, 1);
  const second = w.log.saved.at(-1)!;
  assert.equal(second.attempts, 1);
  assert.equal(await watchDispatch(second, w.deps(Date.parse(second.at) + NO_RUN_MS + 1000)), 'fail');
  assert.equal(w.log.failed.length, 1);
  assert.match(w.log.failed[0]!, /No run appeared/);
});

test('a failed re-dispatch surfaces instead of passing silently', async () => {
  const w = world(() => []);
  w.failRedispatch(new Error('GitHub wouldn\'t start the workflow: 422'));
  assert.equal(await watchDispatch(pending(), w.deps(T0 + NO_RUN_MS + 1000)), 'fail');
  assert.match(w.log.failed[0]!, /422/);
  assert.equal(w.log.saved.at(-1), null);
});

test('startup_failure: retried once after a short wait, then "GitHub failed to start the run" with the link', async () => {
  const bad = run({ id: 50, conclusion: 'startup_failure', createdAt: iso(T0 + 1000) });
  const w = world(() => [bad]);
  assert.equal(await watchDispatch(pending(), w.deps(T0 + RETRY_WAIT_MS - 1000)), 'wait');
  assert.equal(await watchDispatch(pending(), w.deps(T0 + RETRY_WAIT_MS + 1000)), 'retry');
  assert.equal(w.log.redispatched, 1);
  const again = w.log.saved.at(-1)!;
  const bad2 = run({ id: 51, conclusion: 'startup_failure', createdAt: iso(Date.parse(again.at) + 1000) });
  const w2 = world(() => [bad, bad2]);
  assert.equal(await watchDispatch(again, w2.deps(Date.parse(again.at) + 60_000)), 'fail');
  assert.equal(w2.log.failed[0], START_FAILED);
  assert.deepEqual(judgeDispatch(again, bad2, Date.parse(again.at) + 60_000), { action: 'fail', why: START_FAILED, runUrl: bad2.url });
});

test('a deploy run (approved database change) that fails at startup is retried once, then failed with the link', () => {
  const p = pending({ kind: 'deploy', workflow: 'deploy.yml', inputs: { approve_schema: 'abc' } });
  const bad = run({ id: 60, conclusion: 'startup_failure', createdAt: iso(T0 + 500) });
  assert.equal(judgeDispatch(p, bad, T0 + 60_000).action, 'retry');
  assert.equal(judgeDispatch({ ...p, attempts: 1 }, bad, T0 + 60_000).action, 'fail');
});

test('the old run no longer clears a fresh dispatch as stale (the root cause)', () => {
  // Before: the previous finished run, seen 45 s after the flag was set, counted as "the run ended".
  const old = { status: 'completed' };
  assert.equal(runIsStale({ runActive: true, updatedAt: iso(T0) }, old, T0 + 60_000), true, 'status alone cannot tell old from new');
  // Now findRun(since) hides runs created before the dispatch, so reconcile sees no run instead.
  assert.equal(runIsStale({ runActive: true, updatedAt: iso(T0) }, null, T0 + 60_000), false);
});
