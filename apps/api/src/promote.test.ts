import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promote, promoteKey, promoteInProgress, type Confirmed, type PromotePorts, type PromoteInput } from './promote.js';

const base: PromoteInput = { projectId: 1, taskId: 7, userId: 3, sha: 'bbbbbbbb1', testedOnStaging: true, checks: 'passed', stagingUrl: 'https://a-staging.vercel.app' };

function ports(o: { prod?: string | null; anc?: boolean; ff?: any; states?: string[]; code?: string; used?: Set<string>; moved?: string } = {}) {
  const log: string[] = [];
  let t = 0;
  let prod = 'prod' in o ? o.prod! : 'aaaaaaaa1';
  const states = [...(o.states ?? ['READY'])];
  const good = o.code ?? '1234';
  let reads = 0;
  const p: PromotePorts = {
    productionSha: async () => { reads++; return reads > 1 && o.moved ? o.moved : prod; },
    isAncestor: async () => o.anc ?? true,
    fastForward: async (sha) => { log.push('ff:' + sha); const r = o.ff ?? { ok: true }; if (r.ok) prod = sha; return r; },
    deployment: async () => { const s = states.length > 1 ? states.shift()! : states[0]!; return s === 'NONE' ? undefined : { state: s as any, url: 'https://app.example' }; },
    confirm: async (key, code): Promise<Confirmed> => {
      if (!code) return { ok: false, ask: true, line: `Say "deploy, code ${good}".` };
      if (o.used?.has(key + code)) return { ok: false, ask: false, message: 'That code has expired or was already used.' };
      if (code !== good) return { ok: false, ask: false, message: "The code you gave didn't match." };
      o.used?.add(key + code);
      return { ok: true };
    },
    sleep: async (ms) => { t += ms; }, now: () => t,
  };
  return { p, log };
}

test('first call never moves production: says what ships and gives the code', async () => {
  const { p, log } = ports();
  const r = await promote(p, base);
  assert.equal(r.kind, 'ask');
  assert.match((r as any).note, /tested on staging/);
  assert.match((r as any).note, /1234/);
  assert.deepEqual(log, []);
});

test('says when staging was not tested', async () => {
  const { p } = ports();
  const r = await promote(p, { ...base, testedOnStaging: false });
  assert.match((r as any).note, /NOT been tested on staging/);
});

test('wrong code: nothing moves', async () => {
  const { p, log } = ports();
  const r = await promote(p, { ...base, code: '9999' });
  assert.equal(r.kind, 'refused');
  assert.deepEqual(log, []);
});

test('expired or spent code: nothing moves; a second call with the same code is refused', async () => {
  const used = new Set<string>();
  const a = ports({ used });
  assert.equal((await promote(a.p, { ...base, code: '1234' })).kind, 'live');
  const b = ports({ used, prod: 'aaaaaaaa1' });
  const r = await promote(b.p, { ...base, code: '1234' });
  assert.equal(r.kind, 'refused');
  assert.match((r as any).note, /expired|already used/);
  assert.deepEqual(b.log, []);
});

test('the code is bound to user, task, commit and hour', () => {
  const k = promoteKey(base, 0);
  assert.notEqual(k, promoteKey({ ...base, sha: 'other' }, 0));
  assert.notEqual(k, promoteKey({ ...base, taskId: 8 }, 0));
  assert.notEqual(k, promoteKey({ ...base, userId: 4 }, 0));
  assert.notEqual(k, promoteKey(base, 3_600_000));
});

test('right code fast-forwards, waits for READY and gives a rollback hint', async () => {
  const { p, log } = ports({ states: ['NONE', 'BUILDING', 'READY'] });
  const r = await promote(p, { ...base, code: '1234' });
  assert.equal(r.kind, 'live');
  assert.deepEqual(log, ['ff:bbbbbbbb1']);
  assert.match((r as any).note, /roll back.*aaaaaaaa/);
});

test('non-fast-forward is refused before asking, and GitHub refusing is never forced', async () => {
  const a = ports({ anc: false });
  const r = await promote(a.p, { ...base, code: '1234' });
  assert.equal(r.kind, 'refused');
  assert.match((r as any).note, /fast-forward/);
  assert.deepEqual(a.log, []);
  const b = ports({ ff: { ok: false, reason: 'not_ff' } });
  const r2 = await promote(b.p, { ...base, code: '1234' });
  assert.equal(r2.kind, 'refused');
  assert.match((r2 as any).note, /never force/);
});

test('production moving during approval changes nothing', async () => {
  const { p, log } = ports({ moved: 'cccccccc1' });
  const r = await promote(p, { ...base, code: '1234' });
  assert.equal(r.kind, 'refused');
  assert.deepEqual(log, []);
});

test('already live is a no-op', async () => {
  const { p, log } = ports({ prod: 'bbbbbbbb1' });
  assert.equal((await promote(p, { ...base, code: '1234' })).kind, 'already_live');
  assert.deepEqual(log, []);
});

test('concurrent promotes on one project: the second is refused, other projects are free', async () => {
  const slow = ports({ states: ['BUILDING', 'READY'] });
  const gate = slow.p.sleep;
  let release!: () => void;
  const blocked = new Promise<void>((res) => { release = res; });
  slow.p.sleep = async (ms) => { await blocked; await gate(ms); };
  const first = promote(slow.p, { ...base, code: '1234' });
  await new Promise((r) => setImmediate(r));
  assert.equal(promoteInProgress(1), true);
  const second = await promote(ports().p, { ...base, code: '1234' });
  assert.equal(second.kind, 'busy');
  const other = await promote(ports().p, { ...base, projectId: 2, code: '1234' });
  assert.equal(other.kind, 'live');
  release();
  assert.equal((await first).kind, 'live');
  assert.equal(promoteInProgress(1), false);
});

test('failed build and timeout are reported, not called live', async () => {
  assert.equal((await promote(ports({ states: ['ERROR'] }).p, { ...base, code: '1234' })).kind, 'failed');
  assert.equal((await promote(ports({ states: ['BUILDING'] }).p, { ...base, code: '1234', timeoutMs: 100, pollMs: 50 })).kind, 'timeout');
});

test('failing or running checks refuse unless forced', async () => {
  assert.equal((await promote(ports().p, { ...base, checks: 'failed' })).kind, 'refused');
  assert.equal((await promote(ports().p, { ...base, checks: 'running' })).kind, 'refused');
  assert.equal((await promote(ports().p, { ...base, checks: 'failed', force: true, code: '1234' })).kind, 'live');
});
