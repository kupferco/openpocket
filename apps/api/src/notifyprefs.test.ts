import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PREFS, normalizePrefs, shouldPush } from './notifyprefs.js';

test('quiet defaults: live, risky kind and draft warning on, strict off', () => {
  assert.deepEqual(normalizePrefs(undefined), DEFAULT_PREFS);
  assert.deepEqual(normalizePrefs({ live: 'x', strict: 1 }), DEFAULT_PREFS);
});

test('a switched-off class does not push; always-on events do', () => {
  const off = { ...DEFAULT_PREFS, live: false };
  assert.equal(shouldPush(true, off, 'live'), false);
  assert.equal(shouldPush(true, off, 'risky_kind'), true);
  assert.equal(shouldPush(true, off), true);
  assert.equal(shouldPush(false, DEFAULT_PREFS), false);
});

test('quiet-by-default events push only in strict mode', () => {
  assert.equal(shouldPush(true, DEFAULT_PREFS, undefined, true), false);
  const strict = { ...DEFAULT_PREFS, strict: true };
  assert.equal(shouldPush(true, strict, undefined, true), true);
  assert.equal(shouldPush(false, strict), true);
  assert.equal(shouldPush(true, { ...strict, live: false }, 'live'), true);
});
