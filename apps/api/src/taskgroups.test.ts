import test from 'node:test';
import assert from 'node:assert/strict';
import { groupOf, groupCounts } from './taskgroups.js';

const NOW = Date.parse('2026-11-19T00:00:00Z');
const mk = (key: string, waiting: string | null = null, extra: Record<string, unknown> = {}) =>
  ({ status: { key, waiting }, updatedAt: '2026-11-18T00:00:00Z', ...extra }) as never;

test('groups follow the board', () => {
  assert.equal(groupOf(mk('ready', 'Deploy'), NOW), 'needs_action');
  assert.equal(groupOf(mk('working'), NOW), 'in_progress');
  assert.equal(groupOf(mk('working', 'answer'), NOW), 'needs_action');
  assert.equal(groupOf(mk('deploying'), NOW), 'deploying');
  assert.equal(groupOf(mk('queued_prod', 'approve'), NOW), 'needs_action');
  assert.equal(groupOf(mk('awaiting'), NOW), 'awaiting');
  assert.equal(groupOf(mk('backlog'), NOW), 'needs_action'); // not started
  assert.equal(groupOf(mk('paused'), NOW), 'paused');
  assert.equal(groupOf(mk('live'), NOW), 'live');
  assert.equal(groupOf(mk('something_new'), NOW), 'needs_action');
});
test('closed, done and archived tasks are off the board', () => {
  assert.equal(groupOf(mk('closed'), NOW), null);
  assert.equal(groupOf(mk('working', null, { archiveOverride: 'archived' }), NOW), null);
  assert.equal(groupOf(mk('live', null, { updatedAt: '2026-11-01T00:00:00Z' }), NOW), null);
  assert.equal(groupOf(mk('live', null, { updatedAt: '2026-11-01T00:00:00Z', archiveOverride: 'active' }), NOW), 'live');
});
test('an old task still in progress is counted, and counts come in board order', () => {
  const old = mk('working', null, { updatedAt: '2025-01-01T00:00:00Z' });
  const tasks = [...Array.from({ length: 19 }, () => mk('ready', 'Deploy')), old, mk('live')];
  assert.equal(groupCounts(tasks, NOW), 'Needs action: 19, In progress: 1, Live: 1');
  assert.equal(groupCounts([], NOW), 'No open tasks');
});
