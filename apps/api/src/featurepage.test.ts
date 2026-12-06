import test from 'node:test';
import assert from 'node:assert/strict';
import { approveButton, checksStateOf, deleteGate, frontOfQueue, goFirstOverlap, goFirstWarning, goingOutBox, headerPill, releaseQueue, type GoingOutFacts, type QueueFeature } from './featurepage.js';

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

test('delete is blocked by any task and going out; allowed when empty and open', () => {
  assert.equal(deleteGate({ state: 'open', taskCount: 0 }).allowed, true);
  assert.match(deleteGate({ state: 'open', taskCount: 3 }).why, /blocked while the feature has 3 tasks/);
  assert.equal(deleteGate({ state: 'going_out', taskCount: 0 }).allowed, false);
});

const q = (o: Partial<QueueFeature> & { id: number }): QueueFeature => ({ number: o.id, title: `F${o.id}`, state: 'open', prodState: null, goingOutAt: null, goOutRequestedAt: null, deploySha: null, createdAt: '2026-01-01T00:00:00Z', ...o });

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

test('featureapi lists every feature: no solo filter is left', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./featureapi.ts', import.meta.url).pathname.replace('/dist/', '/src/'), 'utf8');
  assert.equal(/includeSolo|\.solo\b/.test(src), false);
});

test('OP #707: delete counts open tasks only, and the message names them', () => {
  assert.equal(deleteGate({ state: 'open', taskCount: 0 }).allowed, true);
  const g = deleteGate({ state: 'open', taskCount: 1 });
  assert.equal(g.allowed, false);
  assert.doesNotMatch(g.why, /Take them out first/);
});

// OP #740: the Approve button
let runN = 0;
const run = (status: string, conclusion: string | null) => ({ name: `wf${runN++}`, status, conclusion, url: 'u' });
test('OP #740: checks passed gives the plain blue Approve', () => {
  assert.deepEqual(approveButton({ label: 'Approve', held: null, checks: 'passed', checksUrl: 'u' }), { label: 'Approve', look: 'primary', disabled: false, checks: 'passed', checksText: 'Checks passed', checksUrl: 'u', note: null });
});
test('OP #740: checks running gives the quiet approve-ahead button', () => {
  const b = approveButton({ label: 'Approve', held: null, checks: 'running', checksUrl: 'u' });
  assert.equal(b.look, 'quiet'); assert.equal(b.disabled, false); assert.equal(b.label, 'Approve when checks pass'); assert.equal(b.checksText, 'Checks running');
});
test('OP #740: checks failed disables it with a red note and the run link', () => {
  const b = approveButton({ label: 'Approve', held: null, checks: 'failed', checksUrl: 'u' });
  assert.equal(b.look, 'disabled'); assert.equal(b.disabled, true); assert.equal(b.note, 'Checks failed'); assert.equal(b.checksUrl, 'u');
});
test('OP #740: tasks still waiting keep the old button', () => {
  const b = approveButton({ label: 'Approve', held: 'Not in yet.', checks: 'running', checksUrl: null });
  assert.equal(b.look, 'disabled'); assert.equal(b.label, 'Approve');
});
test('OP #740: no checks reported is not blocked', () => {
  assert.equal(approveButton({ label: 'Approve', held: null, checks: 'none', checksUrl: null }).look, 'primary');
});
test('OP #740: checks state from runs, failure beats running beats passed', () => {
  assert.equal(checksStateOf([run('completed', 'success'), run('in_progress', null)]).state, 'running');
  assert.equal(checksStateOf([run('completed', 'failure'), run('in_progress', null)]).state, 'failed');
  assert.equal(checksStateOf([run('completed', 'success'), run('completed', 'skipped')]).state, 'passed');
  assert.equal(checksStateOf([]).state, 'none');
  assert.equal(checksStateOf(null).state, 'none');
});

// ---- OP #762: Approve hidden unless approving is possible; the checks line agrees with the box ----
import { featureApproval, reconcileChecks, goingOutBox as goBox } from './featurepage.js';
import { checksView } from './featurechecks.js';

test('feature Approve is shown only while Building and not yet approved', () => {
  assert.equal(featureApproval({ state: 'open', prodState: null, requested: false, box: null }).approvable, true);
});

test('feature Approve is hidden while checking, waiting, going out and when merged into main', () => {
  const checking = goBox({ state: 'open', prodState: 'checking', requested: true, ahead: null, startedAt: null, now: 0, failure: null, runUrl: 'u', pendingChecks: [] });
  const a = featureApproval({ state: 'open', prodState: 'checking', requested: true, box: checking });
  assert.equal(a.approvable, false);
  assert.match(a.stateText!, /Checking/);
  assert.equal(featureApproval({ state: 'open', prodState: null, requested: true, box: null }).approvable, false);
  assert.equal(featureApproval({ state: 'going_out', prodState: 'deploying', requested: true, box: null }).approvable, false);
  assert.equal(featureApproval({ state: 'going_out', prodState: 'live', requested: true, box: null }).approvable, false);
  assert.equal(featureApproval({ state: 'live', prodState: 'live', requested: true, box: null }).approvable, false);
  assert.equal(featureApproval({ state: 'closed', prodState: null, requested: false, box: null }).approvable, false);
});

test('the Checks line and the running-checks box cannot disagree', () => {
  const checking = goBox({ state: 'open', prodState: 'checking', requested: true, ahead: null, startedAt: null, now: 0, failure: null, runUrl: 'https://run', pendingChecks: ['deploy'] });
  const line = reconcileChecks(checksView('none', null), checking)!;
  assert.equal(line.state, 'running');
  assert.equal(line.url, 'https://run');
  // No box, the line is left as GitHub read it.
  assert.equal(reconcileChecks(checksView('none', null), null)!.state, 'none');
});
