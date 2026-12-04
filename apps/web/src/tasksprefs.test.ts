import test from 'node:test';
import assert from 'node:assert/strict';
import { boardAllowed, prefsKey, readPrefs } from './tasksprefs.ts';

const scopes = ['active', 'stale'] as const;
const stages = ['waiting', 'working', 'live'] as const;

test('nothing saved: List, first scope, all stages', () => {
  assert.deepEqual(readPrefs(null, scopes, stages), { mode: 'list', scope: 'active', stage: 'all' });
});
test('a saved pick comes back', () => {
  const raw = JSON.stringify({ mode: 'board', scope: 'active', stage: 'live' });
  assert.deepEqual(readPrefs(raw, scopes, stages), { mode: 'board', scope: 'active', stage: 'live' });
});
test('invalid or corrupt values fall back', () => {
  assert.deepEqual(readPrefs(JSON.stringify({ mode: 'grid', scope: 'x', stage: 'y' }), scopes, stages), { mode: 'list', scope: 'active', stage: 'all' });
  assert.deepEqual(readPrefs('{oops', scopes, stages), { mode: 'list', scope: 'active', stage: 'all' });
});
test('a stored scope that no longer exists (backlog, archive) falls back to Active', () => {
  for (const scope of ['backlog', 'archive']) assert.equal(readPrefs(JSON.stringify({ mode: 'list', scope, stage: 'all' }), scopes, stages).scope, 'active');
});
test('the key is per user', () => {
  assert.notEqual(prefsKey('a'), prefsKey('b'));
});

test('the saved project comes back only if it still exists', async () => {
  const { projectKey, readProject } = await import('./tasksprefs.ts');
  assert.equal(readProject('7', [3, 7]), 7);
  assert.equal(readProject('9', [3, 7]), 0);
  assert.equal(readProject(null, [3, 7]), 0);
  assert.equal(readProject('abc', [3, 7]), 0);
  assert.notEqual(projectKey('a'), projectKey('b'));
});
test('an old saved Live scope becomes Active with the Live chip', () => {
  assert.deepEqual(readPrefs(JSON.stringify({ mode: 'list', scope: 'live', stage: 'all' }), scopes, stages), { mode: 'list', scope: 'active', stage: 'live' });
});

test('a phone never shows the Board, whatever was saved; desktop keeps it', () => {
  assert.equal(boardAllowed(true, true, false, 'board'), false);
  assert.equal(boardAllowed(false, true, false, 'board'), true);
  assert.equal(boardAllowed(false, true, false, 'list'), false);
  assert.equal(boardAllowed(false, false, false, 'board'), false);
  assert.equal(boardAllowed(false, true, true, 'board'), false);
});
