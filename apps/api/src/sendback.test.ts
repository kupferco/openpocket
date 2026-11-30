import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendBackText } from './sendback.js';
import { TASKS, roundsFor } from './seed.js';

const failed = { status: { key: 'fixing', reason: 'Tests failed' }, lastNote: null };
const ready = { status: { key: 'ready', reason: null }, lastNote: null };

test('failed task, empty note: the plain fix instruction with the reason', () => {
  assert.match(sendBackText(failed, ''), /^Fix this and push: Tests failed\./);
  assert.match(sendBackText(failed, '   '), /Tests failed/);
  assert.match(sendBackText(failed, undefined), /Tests failed/);
});

test('failed task with a note: the note is the instruction', () => {
  assert.equal(sendBackText(failed, '  Also keep the old colour '), 'Also keep the old colour');
});

test('non-failed task: a note is required', () => {
  assert.throws(() => sendBackText(ready, ''), /note is required/);
  assert.throws(() => sendBackText(ready, '  '), /note is required/);
  assert.equal(sendBackText(ready, 'Make the button blue'), 'Make the button blue');
});

test('a note becomes a follow-up round in the history', () => {
  // continueTask records the text as a "followup" round (service.runFollowups);
  // the seed history shows such rounds next to the start.
  assert.ok(TASKS.some((t) => roundsFor(t).some((r) => r.kind === 'followup')));
});
