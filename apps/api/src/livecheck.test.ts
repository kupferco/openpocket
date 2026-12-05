import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingFromLive, missingNote } from './livecheck.js';

const has = (set: Record<string, string[]>) => async (a: string, h: string) => (set[h] ?? []).includes(a) || a === h;

test('flags a Live task whose commit is not in the deployed one', async () => {
  const r = await missingFromLive('new', [{ id: 1, prodMergeSha: 'a' }, { id: 2, prodMergeSha: 'b' }], has({ new: ['a'] }));
  assert.deepEqual(r, [2]);
});
test('nothing missing, no sha, or a failed lookup flags nothing', async () => {
  assert.deepEqual(await missingFromLive('new', [{ id: 1, prodMergeSha: 'a' }, { id: 2, prodMergeSha: null }], has({ new: ['a'] })), []);
  assert.deepEqual(await missingFromLive('new', [{ id: 1, prodMergeSha: 'a' }], async () => { throw new Error('x'); }), []);
});
test('note names the tasks', () => {
  assert.match(missingNote([3, 4]), /OP-3, OP-4.*are marked Live/);
});

import { readFileSync } from 'node:fs';
test('prod deploy jobs share one non-cancelling group and build latest main', () => {
  for (const f of ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml']) {
    const s = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.match(s, /deploy-production/);
    assert.match(s, /ref: \$\{\{ github\.ref_name == 'main' && 'main'/);
  }
});
