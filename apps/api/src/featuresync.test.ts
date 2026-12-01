import test from 'node:test';
import assert from 'node:assert/strict';
import { featureSyncPlan } from './featuresync.js';

test('OP #693 C: a clean merge of the feature branch needs no AI, a real conflict does', () => {
  assert.equal(featureSyncPlan('merged'), 'plain');
  assert.equal(featureSyncPlan('nothing'), 'plain');
  assert.equal(featureSyncPlan('conflict'), 'ai');
  assert.equal(featureSyncPlan('error'), 'ai');
});
