import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteGate, emptyFeatures, frontOfQueue, goFirstOverlap, goFirstWarning, goingOutBox, headerPill, releaseQueue, type GoingOutFacts, type QueueFeature } from './featurepage.js';

const facts = (o: Partial<GoingOutFacts> = {}): GoingOutFacts => ({ state: 'open', prodState: null, requested: false, ahead: null, startedAt: null, now: Date.parse('2026-01-01T09:35:00Z'), failure: null, runUrl: 'https://gh/run/1', pendingChecks: [], ...o });

test('nothing to say while building or live', () => {
  assert.equal(goingOutBox(facts()), null);
  assert.equal(goingOutBox(facts({ state: 'live', prodState: 'live' })), null);
});

test('checking has Stop checks, deploying has Stop deploy, failed has Retry deploy', () => {
  assert.deepEqual(goingOutBox(facts({ requested: true, prodState: 'checking' }))!.actions, ['open_run', 'stop_checks']);
  const d = goingOutBox(facts({ state: 'going_out', prodState: 'deploying', startedAt: '2026-01-01T09:33:00Z' }))!;
  assert.deepEqual(d.actions, ['open_run', 'stop_deploy']);
  assert.match(d.text, /09:33 · running 2 mins/);
  const f = goingOutBox(facts({ state: 'going_out', prodState: 'failed', startedAt: '2026-01-01T09:32:00Z' }))!;
  assert.deepEqual(f.actions, ['open_logs', 'retry_deploy']);
  assert.equal(f.dot, 'red');
});

test('waiting its turn names the feature ahead and has no stop button', () => {
  const w = goingOutBox(facts({ requested: true, ahead: { id: 2, number: 22, title: 'Mode' } }))!;
  assert.equal(w.kind, 'waiting');
  assert.deepEqual(w.actions, ['open_feature']);
  assert.equal(headerPill('Building', w, 'open').label, 'Waiting for #22');
});

test('no run link, no run buttons', () => {
  assert.deepEqual(goingOutBox(facts({ requested: true, prodState: 'checking', runUrl: null }))!.actions, ['stop_checks']);
});

test('header pill falls back to the stage', () => {
  assert.deepEqual(headerPill('Building', null, 'open'), { label: 'Building', tone: 'accent' });
  assert.equal(headerPill('Live', null, 'live').tone, 'plain');
});

test('delete is blocked by any task, going out, and solo; allowed when empty and open', () => {
  assert.equal(deleteGate({ state: 'open', solo: false, taskCount: 0 }).allowed, true);
  assert.match(deleteGate({ state: 'open', solo: false, taskCount: 3 }).why, /blocked while the feature has 3 tasks/);
  assert.equal(deleteGate({ state: 'going_out', solo: false, taskCount: 0 }).allowed, false);
  assert.equal(deleteGate({ state: 'open', solo: true, taskCount: 1 }).allowed, false);
  assert.equal(deleteGate({ state: 'open', solo: true, taskCount: 0 }).allowed, true);
});

const q = (o: Partial<QueueFeature> & { id: number }): QueueFeature => ({ number: o.id, title: `F${o.id}`, state: 'open', prodState: null, solo: false, goingOutAt: null, goOutRequestedAt: null, deploySha: null, createdAt: '2026-01-01T00:00:00Z', ...o });

test('queue: deploying one first, this feature second with Go first, latest live last', () => {
  const v = releaseQueue([q({ id: 22, state: 'going_out', prodState: 'deploying', goingOutAt: '2026-01-01T09:00:00Z' }), q({ id: 21 }), q({ id: 5, state: 'live', prodState: 'live' })], 21);
  assert.deepEqual(v.rows.map((r) => [r.number, r.position, r.note]), [[22, 1, 'deploying now'], [21, 2, 'not approved yet'], [5, null, 'went live']]);
  assert.equal(v.canGoFirst, true);
});

test('queue: a failed first row holds the queue and says so; the first feature cannot go first', () => {
  const v = releaseQueue([q({ id: 21, state: 'going_out', prodState: 'failed', goingOutAt: '2026-01-01T09:00:00Z' }), q({ id: 22, goOutRequestedAt: '2026-01-01T09:05:00Z' })], 21);
  assert.equal(v.rows[0]!.pill?.tone, 'red');
  assert.match(v.failedNote!, /waits until this deploy is live or retried/);
  assert.equal(v.canGoFirst, false);
});

test('go first: warning lists shared files, or says the files differ', () => {
  const o = goFirstOverlap(['a.ts', 'b.ts'], [{ number: 22, files: ['b.ts'] }]);
  assert.deepEqual(o, { numbers: [22], files: ['b.ts'] });
  assert.equal(goFirstWarning(21, o, [22]), 'Going first puts #21 ahead of #22. Both change b.ts, so one may need a merge fix.');
  assert.match(goFirstWarning(21, { numbers: [], files: [] }, [22]), /different files/);
});

test('frontOfQueue is one millisecond before the earliest ask', () => {
  assert.equal(frontOfQueue(['2026-01-01T09:00:00.500Z', null], 0).toISOString(), '2026-01-01T09:00:00.499Z');
  assert.equal(frontOfQueue([], 5).getTime(), 5);
});

test('the empty-features view lists exactly the empty open features, solo or not', () => {
  const l = [
    { id: 1, state: 'open', tasksTotal: 0, solo: false },
    { id: 2, state: 'open', tasksTotal: 1, solo: true },
    { id: 3, state: 'open', tasksTotal: 0, solo: true },
    { id: 4, state: 'live', tasksTotal: 0, solo: false },
    { id: 5, state: 'open', tasksTotal: 2, solo: false },
  ];
  assert.deepEqual(emptyFeatures(l).map((f) => f.id), [1, 3]);
});

test('featureapi lists solo features: no list call leaves them out', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./featureapi.ts', import.meta.url).pathname.replace('/dist/', '/src/'), 'utf8');
  assert.equal(/listReleases\((?:p|pr)\.id\)/.test(src), false);
});
