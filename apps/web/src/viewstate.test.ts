import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHash, loadStored, mergeHash, parseHash, resolve, saveStored } from './viewstate.ts';

const spec = { scope: ['active', 'backlog', 'archive'], chip: ['', 'building', 'live'], q: 'text' } as const;
const defaults = { scope: 'active', chip: '', q: '' };

test('parse and build are inverse, empty values left out', () => {
  assert.deepEqual(parseHash('#f.scope=archive&f.q=a%20b'), { 'f.scope': 'archive', 'f.q': 'a b' });
  assert.deepEqual(parseHash('#/view=admin'), { view: 'admin' });
  assert.deepEqual(parseHash(''), {});
  assert.equal(buildHash({ b: '2', a: '1', c: '' }), '#a=1&b=2');
  assert.equal(buildHash({}), '');
  assert.deepEqual(parseHash(buildHash({ q: 'x&y=z' })), { q: 'x&y=z' });
});
test('mergeHash changes some keys and removes empty ones', () => {
  assert.equal(mergeHash('#view=features&f.q=a', { 'f.q': '', 'f.scope': 'archive' }), '#f.scope=archive&view=features');
});
test('nothing anywhere: defaults', () => {
  assert.deepEqual(resolve('f', spec, defaults, {}, {}), defaults);
});
test('storage fills in when the address has nothing for the list', () => {
  assert.deepEqual(resolve('f', spec, defaults, { view: 'features' }, { scope: 'archive', q: 'login' }), { scope: 'archive', chip: '', q: 'login' });
});
test('the address wins over storage, and a missing key there means the default', () => {
  assert.deepEqual(resolve('f', spec, defaults, { 'f.chip': 'live' }, { scope: 'archive', chip: 'building', q: 'x' }), { scope: 'active', chip: 'live', q: '' });
});
test('another list\'s keys are ignored', () => {
  assert.deepEqual(resolve('f', spec, defaults, { 't.scope': 'archive' }, {}), defaults);
});
test('invalid values fall back to the default', () => {
  assert.deepEqual(resolve('f', spec, defaults, { 'f.scope': 'nope', 'f.q': 'x'.repeat(500) }, {}), defaults);
  assert.deepEqual(resolve('f', spec, defaults, {}, { scope: 'nope' }), defaults);
});
test('save then load round trips', () => {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  assert.equal(saveStored('k', { scope: 'archive', q: 'a' }, store), true);
  assert.deepEqual(loadStored('k', store), { scope: 'archive', q: 'a' });
});
test('bad or empty storage gives nothing and never throws', () => {
  const of = (raw: string | null) => ({ getItem: () => raw, setItem: () => undefined });
  assert.deepEqual(loadStored('k', of(null)), {});
  assert.deepEqual(loadStored('k', of('')), {});
  assert.deepEqual(loadStored('k', of('{oops')), {});
  assert.deepEqual(loadStored('k', of('[1,2]')), {});
  assert.deepEqual(loadStored('k', of('{"a":"x","b":3}')), { a: 'x' });
  assert.deepEqual(loadStored('k', null), {});
  const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
  assert.deepEqual(loadStored('k', throwing), {});
  assert.equal(saveStored('k', { a: 'b' }, throwing), false);
  assert.equal(saveStored('k', { a: 'b' }, null), false);
});
