import test from 'node:test';
import assert from 'node:assert/strict';
import { HARD_TOKENS, SOFT_TOKENS, buildSeed, cleanReport, limitsFrom, resumedHeader, sessionPlan, stateAfter, type StoredSession } from './featuresession.js';

const L = limitsFrom({});
const s = (o: Partial<StoredSession> = {}): StoredSession => ({ sessionId: 'abcdef123456', runnerId: 1, state: 'active', lastContextTokens: 50_000, ...o });
const plan = (stored: StoredSession | null, o: { runnerId?: number; busy?: boolean } = {}) => sessionPlan({ stored, runnerId: o.runnerId ?? 1, busy: o.busy ?? false, seed: 'SEED' }, L);

test('defaults are the agreed thresholds', () => {
  assert.deepEqual(L, { softTokens: 120_000, hardTokens: 170_000 });
  assert.equal(SOFT_TOKENS, 120_000); assert.equal(HARD_TOKENS, 170_000);
});

test('limits fall back on bad values and the hard limit is never under the soft one', () => {
  assert.deepEqual(limitsFrom({ session_soft_tokens: 'x', session_hard_tokens: -1 }), L);
  assert.deepEqual(limitsFrom({ session_soft_tokens: 200_000, session_hard_tokens: 150_000 }), { softTokens: 200_000, hardTokens: 200_000 });
});

test('no stored session starts fresh with the seed', () => {
  const p = plan(null);
  assert.equal(p.mode, 'fresh'); assert.equal(p.seed, 'SEED'); assert.equal(p.keep, true); assert.equal(p.id, undefined);
});

test('a small session on the same machine resumes', () => {
  const p = plan(s());
  assert.deepEqual([p.mode, p.id, p.keep], ['resume', 'abcdef123456', true]);
});

test('size is the only reset: compact at the soft limit, fresh at the hard limit', () => {
  assert.equal(plan(s({ lastContextTokens: 119_999 })).mode, 'resume');
  assert.equal(plan(s({ lastContextTokens: 120_000 })).mode, 'compact');
  assert.equal(plan(s({ lastContextTokens: 169_999 })).mode, 'compact');
  assert.equal(plan(s({ lastContextTokens: 170_000 })).mode, 'fresh');
  assert.equal(plan(s({ state: 'heavy', lastContextTokens: 10 })).mode, 'fresh');
});

test('another machine starts fresh', () => assert.equal(plan(s(), { runnerId: 2 }).mode, 'fresh'));

test('a busy session is not shared: fresh run that does not write back', () => {
  const p = plan(s(), { busy: true });
  assert.deepEqual([p.mode, p.keep], ['fresh', false]);
});

test('state after a run follows the size', () => {
  assert.equal(stateAfter(50_000, L), 'active');
  assert.equal(stateAfter(170_000, L), 'heavy');
});

test('the seed lists the other tasks, one line each, and is short', () => {
  const seed = buildSeed({ number: 3, title: 'Checkout' }, [
    { ref: 'OP-1', title: 'Cart', state: 'in feature', summary: 'Added the cart page.\nWith tests.' },
    { ref: 'OP-2', title: 'This one', state: 'working', summary: null },
  ], { thisTask: 'OP-2' });
  assert.match(seed, /Feature F3: Checkout/);
  assert.match(seed, /- OP-1 Cart \(in feature\): Added the cart page\. With tests\./);
  assert.doesNotMatch(seed, /OP-2/);
  assert.match(seed, /\.openpocket\/memory\.md/);
  assert.ok(seed.length < 2500);
});

test('the resumed header names task, branch and base', () => {
  assert.match(resumedHeader({ ref: 'OP-5', branch: 'feat/x', base: 'release/3-a' }), /OP-5, on branch feat\/x, based on release\/3-a/);
});

test('a report is cleaned', () => {
  assert.deepEqual(cleanReport({ id: 'abcdef123456', contextTokens: 5000.7, resumed: true }), { id: 'abcdef123456', contextTokens: 5000, resumed: true });
  assert.equal(cleanReport({ id: 'bad id!', contextTokens: 1 }), null);
  assert.equal(cleanReport(null), null);
});
