import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planAnswersDue, planAnswersMessage, PLAN_QUIET_MS } from './planbatch.js';

test('answers are due after 10 quiet minutes, not before', () => {
  const t = new Date('2026-12-06T10:00:00Z');
  assert.equal(planAnswersDue(t, new Date(t.getTime() + PLAN_QUIET_MS - 1)), false);
  assert.equal(planAnswersDue(t, new Date(t.getTime() + PLAN_QUIET_MS)), true);
});

test('one commit message names every answered question in order', () => {
  assert.equal(planAnswersMessage(7, ['q10', 'q2', 'Q1']), 'OpenPocket #7: Answer Q1, Q2, Q10 in the plan');
});
