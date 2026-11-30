import test from 'node:test';
import assert from 'node:assert/strict';
import { judge } from './transition.js';

test('a listed move is allowed in both modes', () => {
  assert.deepEqual(judge('change', 'queued', 'working', 'agent.started', false), { allowed: true, write: true });
  assert.deepEqual(judge('change', 'queued', 'working', undefined, true), { allowed: true, write: true });
});

test('an unlisted move is a bug: written in log mode, refused when enforcing', () => {
  const log = judge('change', 'closed', 'merged', 'update', false);
  assert.equal(log.allowed, false);
  assert.equal(log.write, true);
  assert.match(log.reason!, /closed -> merged/);
  assert.equal(judge('change', 'closed', 'merged', 'update', true).write, false);
});

test('a known event used for the wrong move is refused by name', () => {
  assert.match(judge('change', 'pr_open', 'merged', 'owner.close', true).reason!, /not allowed on owner.close/);
});
