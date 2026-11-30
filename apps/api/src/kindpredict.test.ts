import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL ??= 'postgres://x@localhost/x';
process.env.ENCRYPTION_KEY ??= 'k'; process.env.ADMIN_PASSWORD ??= 'p'; process.env.MCP_SECRET ??= 'm';
process.env.HOOK_SECRET ??= 'h'; process.env.GITHUB_TOKEN ??= 'g'; process.env.CLAUDE_OAUTH_TOKEN ??= 'c';
const { predictKind, parseKinds } = await import('./kindpredict.js');

test('parses the model answer', () => {
  assert.deepEqual(parseKinds('["preview","database"]'), { kind: 'preview', also: ['database'] });
  assert.deepEqual(parseKinds('Sure: ["planning","preview"]'), { kind: 'planning', also: [] });
  assert.equal(parseKinds('nothing'), null);
  assert.equal(parseKinds('["bogus"]'), null);
});
test('predicted kind carries source predicted', async () => {
  const r = await predictKind('add a column to users', async () => '["database"]');
  assert.deepEqual(r, { kind: 'database', source: 'predicted', also: [] });
});
test('model failure falls back to review', async () => {
  const r = await predictKind('x', async () => { throw new Error('boom'); });
  assert.deepEqual(r, { kind: 'review', source: 'predicted', also: [] });
});
test('garbage falls back to review', async () => {
  assert.equal((await predictKind('x', async () => 'dunno')).kind, 'review');
});
test('timeout falls back to review', async () => {
  const r = await predictKind('x', () => new Promise<string>(() => {}), 20);
  assert.equal(r.kind, 'review');
});
