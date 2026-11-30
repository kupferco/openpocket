import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featureChecksGate, featureWaitingLine, NO_CHECKS_WAIT_MS } from './featurechecks.js';

const base = { total: 3, passed: 3, failed: [] as string[], pending: [] as string[], requestedAt: 0, now: 1000 };

test('a feature waits for its branch checks (OP #669 step 2)', () => {
  assert.equal(featureChecksGate(base).action, 'go');
  assert.equal(featureChecksGate({ ...base, passed: 1, pending: ['test'] }).action, 'wait');
  assert.match(featureChecksGate({ ...base, pending: ['test'] }).line, /Waiting for the feature's checks \(test\)/);
  const f = featureChecksGate({ ...base, failed: ['typecheck'] });
  assert.equal(f.action, 'failed');
  assert.match(f.line, /typecheck/);
});

test('no checks at all is bounded, never a forever wait', () => {
  const none = { ...base, total: 0, passed: 0 };
  assert.equal(featureChecksGate(none).action, 'wait');
  assert.equal(featureChecksGate({ ...none, now: NO_CHECKS_WAIT_MS }).action, 'go');
});

test('the board line says what a feature waits for', () => {
  assert.match(featureWaitingLine('approval')!, /approval on GitHub/);
  assert.match(featureWaitingLine('checking')!, /checks/);
  assert.match(featureWaitingLine('queued')!, /deploy before it/);
  assert.equal(featureWaitingLine('deploying'), null);
  assert.equal(featureWaitingLine(null), null);
});
