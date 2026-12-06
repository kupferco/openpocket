import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultOwnerFilter, mayActOnOwned, ownerFilterKey, ownerMatches, ownersIn, readOwnerFilter, showOwners, ownerName } from './owners.js';
// A variable path: the web file is outside this package's rootDir, so tsc must not follow it (the test still loads it).
const webRules = '../../web/src/tasktablerules.js';

test('only the owner and the project owner act on a thing; others comment', () => {
  for (const role of ['owner', 'admin', 'project_admin'] as const) assert.equal(mayActOnOwned(role, 2, 1), true);
  assert.equal(mayActOnOwned('contributor', 2, 2), true);
  assert.equal(mayActOnOwned('contributor', 2, 1), false);
  assert.equal(mayActOnOwned('contributor', 2, null), true, 'old rows without an owner stay open');
  assert.equal(mayActOnOwned('viewer', 2, 2), false);
  assert.equal(mayActOnOwned('qa', 2, 2), false);
});

test('the owner filter: All, Mine, one person', () => {
  assert.equal(ownerMatches('all', 5, 1), true);
  assert.equal(ownerMatches('mine', 1, 1), true);
  assert.equal(ownerMatches('mine', 5, 1), false);
  assert.equal(ownerMatches(5, 5, 1), true);
  assert.equal(ownerMatches(5, 6, 1), false);
});

test('Mine is the default only for non-owners on a shared instance', () => {
  assert.equal(defaultOwnerFilter(true, false), 'mine');
  assert.equal(defaultOwnerFilter(true, true), 'all');
  assert.equal(defaultOwnerFilter(false, false), 'all', 'one person: nothing changes');
});

test('the saved choice is read back, a stale person is dropped', () => {
  assert.equal(readOwnerFilter('mine', []), 'mine');
  assert.equal(readOwnerFilter('all', []), 'all');
  assert.equal(readOwnerFilter('7', [7, 8]), 7);
  assert.equal(readOwnerFilter('9', [7, 8]), null);
  assert.equal(readOwnerFilter(null, [7]), null);
  assert.notEqual(ownerFilterKey('a'), ownerFilterKey('b'));
});

test('owners show only when several people own things', () => {
  assert.equal(showOwners([1, 1, null]), false);
  assert.equal(showOwners([1, 2]), true);
  const a = { id: 1, name: 'A', login: 'a', avatarUrl: null }, b = { id: 2, name: 'B', login: 'b', avatarUrl: null };
  assert.deepEqual(ownersIn([{ owner: a }, { owner: b }, { owner: a }, {}]), [a, b]);
  assert.equal(ownerName({ name: ' ', login: 'x' }), 'x');
});

test('the Owner column is added after Project, and only when shown', async () => {
  const { withOwnerColumn } = (await import(webRules)) as { withOwnerColumn: (c: string[], on: boolean) => string[] };
  const cols = ['task', 'project', 'status'] as const;
  assert.deepEqual(withOwnerColumn([...cols], true), ['task', 'project', 'owner', 'status']);
  assert.deepEqual(withOwnerColumn([...cols], false), [...cols]);
});
