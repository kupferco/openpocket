import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIMITS, judgeRun, limitsFromHistory } from './stuckrun.js';

const M = 60_000;
const at = (min: number) => 1_000_000_000 + min * M;

test('a run with recent steps is left alone', () => {
  assert.deepEqual(judgeRun({ startedAt: at(0), lastActivityAt: at(19), now: at(20) }), { action: 'ok' });
});

test('no step for the quiet limit stops it with the reason', () => {
  const v = judgeRun({ startedAt: at(0), lastActivityAt: at(5), now: at(36) });
  assert.equal(v.action, 'stop');
  assert.equal(v.action === 'stop' && v.text, 'Stopped: no progress for 31 minutes');
});

test('a run that never reported counts quiet time from its start', () => {
  assert.equal(judgeRun({ startedAt: at(0), lastActivityAt: null, now: at(29) }).action, 'ok');
  assert.equal(judgeRun({ startedAt: at(0), lastActivityAt: null, now: at(31) }).action, 'stop');
});

test('a step from an earlier run does not count', () => {
  assert.equal(judgeRun({ startedAt: at(100), lastActivityAt: at(10), now: at(110) }).action, 'ok');
});

test('long but active runs warn at 45 and stop at the cap', () => {
  assert.deepEqual(judgeRun({ startedAt: at(0), lastActivityAt: at(46), now: at(47) }), { action: 'warn', minutes: 47 });
  const v = judgeRun({ startedAt: at(0), lastActivityAt: at(90), now: at(91) });
  assert.equal(v.action === 'stop' && v.reason, 'cap');
});

test('limits come from history, and default with too few runs', () => {
  assert.deepEqual(limitsFromHistory([10 * M, 12 * M]), DEFAULT_LIMITS);
  const fast = Array.from({ length: 20 }, (_, i) => (8 + i) * M);
  const l = limitsFromHistory(fast);
  assert.equal(l.capMs, 54 * M); // 2x p95 (27 min)
  assert.equal(limitsFromHistory(Array.from({ length: 20 }, () => 60 * M)).capMs, 90 * M);
  assert.ok(l.warnMs < l.capMs);
});
