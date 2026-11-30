import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GET, health } from './health.ts';

test('health reports ok with a timestamp', () => {
  const h = health();
  assert.equal(h.ok, true);
  assert.ok(!Number.isNaN(Date.parse(h.time)));
});

test('GET /api/health answers 200 JSON', async () => {
  const res = GET();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
});
