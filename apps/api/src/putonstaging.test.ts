import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putOnStaging, resetStagingData, type StagingDb, type StagingPlan, type StagingPorts } from './putonstaging.js';

const URL = 'https://my-app-staging.vercel.app';
function ports(o: { merge?: any; states?: string[]; plan?: StagingPlan; apply?: 'applied' | 'changed'; noDb?: boolean } = {}) {
  const log: string[] = [];
  let t = 0;
  const states = [...(o.states ?? ['READY'])];
  const db: StagingDb = {
    plan: async () => o.plan ?? { hash: 'h1', lines: [], destructive: [], empty: true },
    apply: async (h) => { log.push('apply:' + h); return o.apply ?? 'applied'; },
    reset: async () => { log.push('reset'); },
  };
  const p: StagingPorts = {
    merge: async () => { log.push('merge'); return o.merge ?? { ok: true, sha: 'abc' }; },
    deployment: async (sha) => { log.push('dep:' + sha); const s = states.length > 1 ? states.shift()! : states[0]!; return s === 'NONE' ? undefined : { state: s as any, url: 'x' }; },
    db: o.noDb ? undefined : db,
    sleep: async (ms) => { t += ms; }, now: () => t,
  };
  return { p, log };
}

test('merges, waits for READY and reports the stable staging link', async () => {
  const { p, log } = ports({ states: ['NONE', 'BUILDING', 'READY'], noDb: true });
  const r = await putOnStaging(p, { stagingUrl: URL });
  assert.equal(r.kind, 'on_staging');
  assert.equal((r as any).url, URL);
  assert.equal((r as any).schema, 'none');
  assert.deepEqual(log, ['merge', 'dep:abc', 'dep:abc', 'dep:abc']);
});

test('a failed or cancelled build is reported, not READY', async () => {
  const r = await putOnStaging(ports({ states: ['BUILDING', 'ERROR'] }).p, { stagingUrl: URL });
  assert.equal(r.kind, 'failed');
  assert.match(r.note, /build failed/);
});

test('still building at the deadline: a timeout with the sha', async () => {
  const r = await putOnStaging(ports({ states: ['BUILDING'] }).p, { stagingUrl: URL, timeoutMs: 20_000, pollMs: 5000 });
  assert.equal(r.kind, 'timeout');
});

test('merge conflict and refusal change nothing else', async () => {
  const a = ports({ merge: { ok: false, conflict: true } });
  assert.equal((await putOnStaging(a.p, { stagingUrl: URL })).kind, 'refused');
  const b = ports({ merge: { ok: false, message: 'nope' } });
  assert.match((await putOnStaging(b.p, { stagingUrl: URL })).note, /nope/);
  assert.deepEqual(a.log, ['merge']);
});

const plan = (destructive: string[]): StagingPlan => ({ hash: 'abcdef123456', lines: ['adds a column done to todos'], destructive, empty: false });

test('non-destructive plan is applied automatically to staging', async () => {
  const { p, log } = ports({ plan: plan([]) });
  const r = await putOnStaging(p, { stagingUrl: URL });
  assert.equal((r as any).schema, 'applied');
  assert.ok(log.indexOf('merge') < log.indexOf('apply:abcdef123456'));
});

test('an empty plan applies nothing', async () => {
  const { p, log } = ports();
  assert.equal(((await putOnStaging(p, { stagingUrl: URL })) as any).schema, 'noop');
  assert.ok(!log.some((l) => l.startsWith('apply')));
});

test('a destructive plan needs approval and nothing is merged without it', async () => {
  const { p, log } = ports({ plan: plan(['drops column old']) });
  const r = await putOnStaging(p, { stagingUrl: URL });
  assert.equal(r.kind, 'needs_approval');
  assert.deepEqual(log, []);
  const wrong = await putOnStaging(p, { stagingUrl: URL, approvedHash: 'other' });
  assert.equal(wrong.kind, 'needs_approval');
  const ok = await putOnStaging(p, { stagingUrl: URL, approvedHash: 'abcdef123456' });
  assert.equal(ok.kind, 'on_staging');
});

test('a plan that changed before applying is refused', async () => {
  const r = await putOnStaging(ports({ plan: plan([]), apply: 'changed' }).p, { stagingUrl: URL });
  assert.equal(r.kind, 'failed');
  assert.match(r.note, /applied nothing/);
});

test('reset is request-only, staging-only and needs a database', async () => {
  const { p, log } = ports();
  assert.equal((await resetStagingData(p, { requested: false })).ok, false);
  assert.equal((await resetStagingData(p, { requested: true, branch: 'main' })).ok, false);
  assert.equal((await resetStagingData({ db: undefined }, { requested: true })).ok, false);
  assert.deepEqual(log, []);
  assert.equal((await resetStagingData(p, { requested: true })).ok, true);
  assert.deepEqual(log, ['reset']);
});
