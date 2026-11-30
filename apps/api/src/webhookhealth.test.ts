import test from 'node:test';
import assert from 'node:assert/strict';
import { webhookNotes, type HealthRow } from './webhookhealth.js';

const now = Date.parse('2026-11-28T20:30:00Z');
const row = (o: Partial<HealthRow>): HealthRow => ({ projectId: 1, project: 'Bakery', repo: 'a/b', openMerged: 1, oldestMergedAt: '2026-11-28T20:00:00Z', lastEventAt: '2026-11-28T19:12:00Z', ...o });

test('silent webhook with an old merged task is noted', () => {
  const n = webhookNotes([row({})], now);
  assert.equal(n.length, 1);
  assert.match(n[0]!.text, /78 minutes/);
});
test('never any delivery is noted too', () => assert.match(webhookNotes([row({ lastEventAt: null })], now)[0]!.text, /ever been recorded/));
test('recent delivery, young merge or nothing merged is quiet', () => {
  assert.equal(webhookNotes([row({ lastEventAt: '2026-11-28T20:25:00Z' })], now).length, 0);
  assert.equal(webhookNotes([row({ oldestMergedAt: '2026-11-28T20:25:00Z' })], now).length, 0);
  assert.equal(webhookNotes([row({ openMerged: 0, oldestMergedAt: null })], now).length, 0);
});
