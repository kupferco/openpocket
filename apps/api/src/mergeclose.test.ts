import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeCloseBlocker, openQuestions, type MergeCloseTask } from './mergeclose.js';

const base: MergeCloseTask = { taskType: 'planning', state: 'pr_open', runActive: false, checks: 'passed', prNumber: 3, planTotal: 4, planAnswered: 4 };
const open = { state: 'open', merged: false };

test('a finished plan with all answers merges', () => {
  assert.equal(mergeCloseBlocker(base, open, false), null);
});
test('a diagnosis with findings merges, open-question counts do not apply', () => {
  assert.equal(mergeCloseBlocker({ ...base, taskType: 'diagnosis', planTotal: 5, planAnswered: 0 }, open, false), null);
});
test('a code task is refused with the reason', () => {
  assert.match(mergeCloseBlocker({ ...base, taskType: 'change' }, open, true)!, /changes code/);
});
test('open questions need a confirm, then merge', () => {
  const t = { ...base, planAnswered: 1 };
  assert.equal(openQuestions(t), 3);
  assert.match(mergeCloseBlocker(t, open, false)!, /^needs_confirm: 3 plan questions are still open/);
  assert.equal(mergeCloseBlocker(t, open, true), null);
});
test('running, failed checks, no PR and already merged are refused', () => {
  assert.match(mergeCloseBlocker({ ...base, runActive: true }, open, false)!, /still running/);
  assert.match(mergeCloseBlocker({ ...base, checks: 'failed' }, open, false)!, /checks failed/);
  assert.match(mergeCloseBlocker({ ...base, checks: 'running' }, open, false)!, /still running/);
  assert.match(mergeCloseBlocker(base, null, false)!, /no open pull request/);
  assert.match(mergeCloseBlocker(base, { state: 'closed', merged: true }, false)!, /already merged/);
  assert.match(mergeCloseBlocker({ ...base, state: 'closed' }, open, false)!, /already closed/);
});
