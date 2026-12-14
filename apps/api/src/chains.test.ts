import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CHAINS, CHAIN_EVENTS, STEP_NAMES, STEP_WAITER, EVENT_TASK_STATE, isLifecycleState, waiterKind, runChains, resumeChains, isHiccup, dedupeKey,
  type ChainDeps, type ChainEvent, type ChainStore, type StepFn, type StepName, type StepRow, type NewStep, type StepState,
} from './chains.js';
import { STEPS } from './chainswire.js';

// ---- an in-memory store with the same rules as chain_steps ----
function memStore(): ChainStore & { rows: StepRow[] } {
  const rows: StepRow[] = [];
  const created = new Map<number, Date>();
  return {
    rows,
    async add(list: NewStep[]) {
      const out: StepRow[] = [];
      for (const n of list) {
        if (rows.some((r) => r.dedupeKey === n.dedupeKey && r.step === n.step)) continue;
        const row: StepRow = { ...n, id: rows.length + 1, state: 'waiting', attempts: 0, result: null, reason: null, startedAt: null };
        rows.push(row); created.set(row.id, new Date()); out.push({ ...row });
      }
      return out;
    },
    async claim(id) { const r = rows.find((x) => x.id === id)!; if (r.state !== 'waiting') return false; r.state = 'running'; r.startedAt = new Date().toISOString(); return true; },
    async finish(id, state: StepState, p = {}) { const r = rows.find((x) => x.id === id)!; r.state = state; if (p.result != null) r.result = p.result; if (p.reason != null) r.reason = p.reason; if (p.attempts != null) r.attempts = p.attempts; },
    async waiting() { return rows.filter((r) => r.state === 'waiting').map((r) => ({ ...r })); },
    async older(state, before) { return rows.filter((r) => r.state === state && (state === 'running' ? new Date(r.startedAt ?? 0) : created.get(r.id)!) < before).map((r) => ({ ...r })); },
  };
}
const ok: StepFn = async () => ({ result: 'done' });
function deps(over: Partial<Record<StepName, StepFn>> = {}) {
  const store = memStore();
  const told: string[] = [];
  const calls: string[] = [];
  const steps = Object.fromEntries(STEP_NAMES.map((n) => [n, async (ev: ChainEvent) => { calls.push(n); return (over[n] ?? ok)(ev); }])) as Record<StepName, StepFn>;
  const d: ChainDeps = { store, steps, tell: async (_r, why) => { told.push(why); } };
  return { d, store, told, calls };
}
const live = (id = 1): ChainEvent => ({ kind: 'task.live', subjectType: 'task', subjectId: id, projectId: 1 });

// ---- the table ----
test('every step named in the table has a function, and every function is used', () => {
  const used = new Set(Object.values(CHAINS).flat());
  for (const name of used) assert.ok(typeof STEPS[name] === 'function', `no function for step ${name}`);
  for (const name of Object.keys(STEPS)) assert.ok(used.has(name as StepName), `step ${name} is in no entry`);
  for (const name of STEP_NAMES) assert.ok(used.has(name) && STEP_WAITER[name], name);
  assert.deepEqual(Object.keys(CHAINS).sort(), [...CHAIN_EVENTS].sort());
});

test('the table reads state names from lifecycle.ts and changes nothing there', () => {
  for (const s of Object.values(EVENT_TASK_STATE)) assert.ok(isLifecycleState(s as string), String(s));
  const src = readFileSync(fileURLToPath(new URL('./chains.ts', import.meta.url)), 'utf8');
  assert.match(src, /from '\.\/lifecycle\.js'/);
  assert.doesNotMatch(src, /import .*(autopilot|prodtrain|conflictengine)/i);
});

test('a waiting task is exactly one of three kinds', () => {
  assert.equal(waiterKind({ dependsOn: [] }), 'dependents');
  assert.equal(waiterKind({ dependsOn: [{ taskId: 1, criterion: 'after_live' }] }), 'dependents');
  assert.equal(waiterKind({ dependsOn: [], deployAfter: { ids: [1] } }), 'deploy_after');
  assert.equal(waiterKind({ dependsOn: [], sendAfter: { ids: [1] } }), 'send_after');
});

// ---- the runner ----
test('an event runs its steps in the table order and records each', async () => {
  const { d, store, calls } = deps();
  const r = await runChains(live(), d);
  assert.deepEqual(calls, [...CHAINS['task.live']]);
  assert.deepEqual(r, { steps: 3, done: 3, stopped: 0 });
  assert.deepEqual(store.rows.map((x) => x.state), ['done', 'done', 'done']);
});

test('the same event twice adds nothing and runs nothing twice (dedupe)', async () => {
  const { d, store, calls } = deps();
  await runChains(live(), d);
  const again = await runChains(live(), d);
  assert.equal(calls.length, 3);
  assert.equal(store.rows.length, 3);
  assert.equal(again.done, 0);
  await runChains(live(2), d);
  assert.equal(store.rows.length, 6);
  assert.equal(dedupeKey({ ...live(), dedupe: 'x' }), 'x');
});

test('a step that is already claimed is not run again', async () => {
  const { d, store, calls } = deps();
  const first = await store.add([{ chainId: 'k', eventKind: 'task.live', dedupeKey: 'k', subjectType: 'task', subjectId: 1, projectId: 1, step: 'release_dependents', position: 0, causedBy: null }]);
  await store.claim(first[0]!.id);
  await runChains({ ...live(), dedupe: 'k' }, d);
  assert.ok(!calls.includes('release_dependents'));
});

test('a real failure stops at once, tells the owner once and holds back the rest', async () => {
  const { d, store, told, calls } = deps({ release_dependents: async () => { throw new Error('Permission denied on the repository'); } });
  const r = await runChains(live(), d);
  assert.equal(r.stopped, 1);
  assert.deepEqual(calls, ['release_dependents']);
  assert.equal(store.rows[0]!.state, 'stopped');
  assert.equal(store.rows[0]!.reason, 'Permission denied on the repository');
  assert.equal(told.length, 1);
  assert.equal(store.rows[1]!.state, 'waiting');
});

test('a step that answers stop is stopped with its reason', async () => {
  const { d, store, told } = deps({ release_dependents: async () => ({ result: 'stop', reason: 'checks failed on OP-1' }) });
  await runChains(live(), d);
  assert.equal(store.rows[0]!.reason, 'checks failed on OP-1');
  assert.deepEqual(told, ['checks failed on OP-1']);
});

test('a hiccup is retried once quietly, then stops and tells', async () => {
  let n = 0;
  const { d, store, told } = deps({ release_dependents: async () => { n++; throw new Error('fetch failed: GitHub unreachable'); } });
  assert.ok(isHiccup(new Error('fetch failed')));
  assert.ok(!isHiccup(new Error('merge conflict in a.ts')));
  await runChains(live(), d);
  assert.equal(store.rows[0]!.state, 'waiting');
  assert.equal(told.length, 0, 'quiet the first time');
  await resumeChains(d);
  assert.equal(n, 2);
  assert.equal(store.rows[0]!.state, 'stopped');
  assert.equal(told.length, 1);
});

test('a hiccup that clears on the retry finishes the chain without a word', async () => {
  let n = 0;
  const { d, store, told } = deps({ release_dependents: async () => { if (n++ === 0) throw new Error('ECONNRESET'); return { result: 'done' }; } });
  await runChains(live(), d);
  await resumeChains(d);
  assert.deepEqual(store.rows.map((x) => x.state), ['done', 'done', 'done']);
  assert.equal(told.length, 0);
});

test('a wait holds the chain until the sweep runs it again', async () => {
  let ready = false;
  const { d, store } = deps({ release_dependents: async () => (ready ? { result: 'done' } : { result: 'wait', note: 'not yet' }) });
  await runChains(live(), d);
  assert.equal(store.rows[0]!.state, 'waiting');
  ready = true;
  await resumeChains(d);
  assert.deepEqual(store.rows.map((x) => x.state), ['done', 'done', 'done']);
});

test('the sweep stops a step that ran or waited too long, saying "stuck", and never silently', async () => {
  const { d, store, told } = deps();
  const added = await store.add([{ chainId: 'k', eventKind: 'task.live', dedupeKey: 'k', subjectType: 'task', subjectId: 1, projectId: 1, step: 'release_send_after', position: 2, causedBy: null }]);
  await store.claim(added[0]!.id);
  d.now = () => new Date(Date.now() + 11 * 60_000);
  const r = await resumeChains(d);
  assert.equal(r.stuck, 1);
  assert.equal(store.rows[0]!.state, 'stopped');
  assert.equal(store.rows[0]!.reason, 'stuck');
  assert.equal(told.length, 1);
});

test('the sweep event runs every step without storing anything', async () => {
  const { d, store, calls } = deps();
  await runChains({ kind: 'chains.sweep', subjectType: 'sweep', subjectId: null, projectId: null }, d);
  assert.equal(calls.length, 3);
  assert.equal(store.rows.length, 0);
});

test('events nothing follows yet do nothing', async () => {
  const { d, store } = deps();
  const r = await runChains({ kind: 'feature.clash', subjectType: 'feature', subjectId: 1, projectId: 1 }, d);
  assert.equal(r.steps, 0);
  assert.equal(store.rows.length, 0);
});

// ---- the old paths are gone (like gates.test.ts: grep for copies) ----
const src = (f: string) => readFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), 'utf8');
const prod = () => readdirSync(fileURLToPath(new URL('.', import.meta.url))).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

test('no old direct call or sweep loop is left: the chain manager is the only caller', () => {
  for (const f of prod()) {
    const text = src(f);
    assert.doesNotMatch(text, /releaseDependentsOf|releaseMissedDependents|taskApproved|\bcheckAwaiting\b(?!Task|Push)/, `${f} still has an old release call`);
    // Only the chain steps (chainswire.ts) release waiters; service.ts defines it.
    if (!['service.ts', 'chainswire.ts'].includes(f)) assert.doesNotMatch(text, /releaseWaiters\(/, `${f} releases waiters outside the table`);
  }
  assert.match(src('index.ts'), /sweepChains/);
  assert.match(src('eventwire.ts'), /emitChain\('task\.live'/);
  assert.match(src('releasewire.ts'), /raiseChain\('task\.in_feature'/);
  assert.match(src('service.ts'), /raiseChain\('task\.ready'/);
  assert.match(src('service.ts'), /raiseChain\('task\.closed'/);
});

test('the chain manager knows nothing of the train, autopilot or the conflict engine, and has no switch', () => {
  for (const f of ['chains.ts', 'chainswire.ts', 'repos/chainsteps.ts']) {
    const text = src(f);
    assert.doesNotMatch(text, /from '\.\/?\.?\/?(prodtrain|autopilot|conflictengine|trainlifecycle|directdeploy)/, f);
    assert.doesNotMatch(text, /chains_auto|train_enabled/, f);
  }
  assert.doesNotMatch(src('settings.ts'), /chains/);
});

test('chain_steps is additive and unique per (dedupe key, step)', () => {
  const sql = src('schema.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS chain_steps/);
  assert.match(sql, /UNIQUE \(dedupe_key, step\)/);
});
