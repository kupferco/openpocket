import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conflictLine, conflictType } from './conflicts.js';

test('conflictType: riskiest wins', () => {
  assert.equal(conflictType(['package-lock.json']), 'lockfile');
  assert.equal(conflictType(['package-lock.json', 'docs/screenshots/a.png']), 'generated');
  assert.equal(conflictType(['package-lock.json', 'apps/api/src/service.ts']), 'other');
  assert.equal(conflictType(['apps/api/src/schema.sql', 'apps/api/src/service.ts']), 'schema');
  assert.equal(conflictType(['.github/workflows/deploy.yml', 'a.ts']), 'pipeline');
  assert.equal(conflictType([]), 'other');
});

test('conflictLine counts', () => {
  assert.equal(conflictLine({ total: 0, mechanical: 0, ai: 0, dani: 0, open: 0 }), 'No conflicts recorded yet.');
  assert.equal(conflictLine({ total: 1, mechanical: 1, ai: 0, dani: 0, open: 0 }), '1 conflict: 1 by script.');
  assert.equal(conflictLine({ total: 4, mechanical: 2, ai: 1, dani: 1, open: 0 }), '4 conflicts: 2 by script, 1 by AI, 1 needed you.');
});

test('aiSyncNote marks an AI resolution for a look; other notes pass through', async () => {
  const { aiSyncNote, trimHunks, AI_MAX_ROUNDS } = await import('./conflicts.js');
  assert.equal(aiSyncNote('resolved', ['a.ts', 'b.ts'], 'x'), 'Resolved by AI, look at it: fixed a conflict in a.ts, b.ts');
  assert.equal(aiSyncNote('failed', ['a.ts'], 'Could not sync'), 'Could not sync');
  assert.equal(AI_MAX_ROUNDS, 2);
  assert.ok(trimHunks('x'.repeat(7000)).length < 6100);
});

test('conflictWithNote names the other task and files', async () => {
  const { conflictWithNote } = await import('./conflicts.js');
  assert.equal(conflictWithNote(['a.ts', 'b.ts'], [{ id: 5, files: ['a.ts'], state: 'pr_open' }, { id: 9, files: ['b.ts', 'c.ts'], state: 'merged' }]), 'Conflicts with OP-9 (merged), in b.ts; OP-5 (still open), in a.ts.');
  assert.equal(conflictWithNote(['a.ts'], [{ id: 5, files: ['z.ts'], state: 'merged' }]), null);
  assert.equal(conflictWithNote([], []), null);
});
