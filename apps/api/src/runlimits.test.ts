import test from 'node:test';
import assert from 'node:assert/strict';
import { runCaps, projectRunLimits, loopWarning, CAPS } from './runlimits.js';
import { defaultSettings } from './settings.js';

test('caps by kind', () => {
  assert.deepEqual(runCaps({ taskType: 'planning' }), CAPS.light);
  assert.deepEqual(runCaps({ kind: 'review' }), CAPS.light);
  assert.deepEqual(runCaps({ kind: 'preview' }), CAPS.code);
  assert.deepEqual(runCaps({ taskType: 'diagnosis' }), CAPS.big);
  assert.deepEqual(runCaps({ bigSteps: 4 }), CAPS.big);
});

test('project limits default to 15, 30 and 10 minutes, big tasks keep their cap', () => {
  const s = defaultSettings();
  const l = projectRunLimits(s, {});
  assert.deepEqual([l.warnMs, l.capMs, l.quietMs], [15 * 60_000, 30 * 60_000, 10 * 60_000]);
  assert.equal(projectRunLimits(s, { bigSteps: 3 }).capMs, 300 * 60_000);
  assert.equal(projectRunLimits({ ...s, run_stop_minutes: 45 }, {}).capMs, 45 * 60_000);
});

test('loop warning from round 3', () => {
  assert.equal(loopWarning(2), null);
  assert.match(loopWarning(3)!, /Find out what failed/);
  assert.match(loopWarning(4, true)!, /same failure again/);
});
