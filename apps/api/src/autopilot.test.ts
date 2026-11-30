import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AUTOPILOT, OWNER_AUTOPILOT, autopilotAllows, autopilotSentence, autopilotWarnings, categoriesOf, mergeAutopilot, normalizeAutopilot } from './autopilot.js';

test('nothing stored means off with the careful defaults', () => {
  assert.deepEqual(normalizeAutopilot(null), DEFAULT_AUTOPILOT);
  assert.equal(DEFAULT_AUTOPILOT.enabled, false);
  assert.equal(DEFAULT_AUTOPILOT.goLive, false);
});

test('bad values are ignored, thresholds clamped', () => {
  const s = normalizeAutopilot({ enabled: 'yes', riskThreshold: 7, categories: { database: true, nope: true, docs: 'x' } });
  assert.equal(s.enabled, false);
  assert.equal(s.riskThreshold, 1);
  assert.equal(s.categories.database, true);
  assert.equal(s.categories.docs, true);
});

test('a patch changes only the fields given', () => {
  const s = mergeAutopilot(OWNER_AUTOPILOT, { categories: { visual: true } });
  assert.equal(s.categories.visual, true);
  assert.equal(s.categories.database, true);
  assert.equal(s.riskThreshold, 1);
});

test('categories: repo-only is docs, planning is plans, unknown is visual, riskiest parts all count', () => {
  assert.deepEqual(categoriesOf({ kind: 'review', kindAlso: [], changeType: 'repo' }), ['review']);
  assert.deepEqual(categoriesOf({ kind: 'preview', kindAlso: [], changeType: 'repo' }), ['docs']);
  assert.deepEqual(categoriesOf({ kind: 'planning', kindAlso: [] }), ['plans']);
  assert.deepEqual(categoriesOf({ kind: null, kindAlso: [] }), ['visual']);
  assert.deepEqual(categoriesOf({ kind: 'preview', kindAlso: ['workflow'], changeType: 'app' }).sort(), ['visual', 'workflow']);
  assert.deepEqual(categoriesOf({ kind: 'preview', kindAlso: [], changeType: 'app', files: ['src/a.test.ts', 'tests/b.ts'] }), ['tests']);
});

test('off never approves; owner template approves all but visual', () => {
  assert.equal(autopilotAllows(DEFAULT_AUTOPILOT, { kind: 'review', kindAlso: [] }, 0.1).allowed, false);
  assert.equal(autopilotAllows(OWNER_AUTOPILOT, { kind: 'database', kindAlso: [] }, 0.9).allowed, true);
  const v = autopilotAllows(OWNER_AUTOPILOT, { kind: 'preview', kindAlso: [], changeType: 'app' }, 0.35);
  assert.equal(v.allowed, false);
  assert.match(v.why, /Visual changes/);
});

test('threshold and missing score stop it', () => {
  const s = { ...DEFAULT_AUTOPILOT, enabled: true };
  assert.equal(autopilotAllows(s, { kind: 'review', kindAlso: [] }, 0.1).allowed, true);
  assert.equal(autopilotAllows(s, { kind: 'review', kindAlso: [] }, 0.5).allowed, false);
  assert.equal(autopilotAllows(s, { kind: 'review', kindAlso: [] }, null).allowed, false);
});

test('warnings recommend against high risk but never block', () => {
  assert.deepEqual(autopilotWarnings(DEFAULT_AUTOPILOT), []);
  assert.deepEqual(autopilotWarnings({ ...DEFAULT_AUTOPILOT, enabled: true }), []);
  const w = autopilotWarnings(OWNER_AUTOPILOT).join(' ');
  assert.match(w, /high-risk/);
  assert.match(w, /Database/);
  assert.match(w, /Workflow/);
  assert.match(autopilotSentence(OWNER_AUTOPILOT), /always comes to you: visual changes/);
});
