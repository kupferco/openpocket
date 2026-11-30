import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFreshTestUser, freshLoginEnabled } from './previewfresh.js';

test('the fresh test login exists only in a preview, single or multi mode', () => {
  assert.equal(freshLoginEnabled('preview', 'multi'), true);
  for (const env of ['production', 'staging', 'viber-staging', '']) assert.equal(freshLoginEnabled(env, 'multi'), false);
  assert.equal(freshLoginEnabled('preview', 'single'), true);
});

test('each tap makes a new test user flagged is_test', async () => {
  const seen: unknown[][] = [];
  const q = async (sql: string, p: unknown[]) => { assert.match(sql, /is_test/); seen.push(p); return { rows: [{ id: '7' }] }; };
  assert.equal(await createFreshTestUser(q), 7);
  await createFreshTestUser(q);
  assert.notEqual(seen[0]![0], seen[1]![0]);
});
