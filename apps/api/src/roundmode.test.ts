import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIGHT_LABEL, modeForFollowUp, mustFullCheckFirst } from './roundmode.js';

test('follow-ups on an open PR are in-between, the first round is final', () => {
  assert.equal(modeForFollowUp({ prNumber: 5 }), 'in_between');
  assert.equal(modeForFollowUp({ prNumber: null }), 'final');
});

test('deploys need the full check when the round was in-between or the label is on', () => {
  assert.equal(mustFullCheckFirst('in_between', []), true);
  assert.equal(mustFullCheckFirst('final', [LIGHT_LABEL]), true);
  assert.equal(mustFullCheckFirst(null, ['bug']), false);
  assert.equal(mustFullCheckFirst('final', null), false);
});
