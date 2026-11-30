import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

// config.ts reads the environment once at import, so each case runs the real
// admin router in its own process and asks it over HTTP.
const SCRIPT = `
import express from 'express';
const { admin } = await import('./src/routes/admin.ts');
const app = express();
app.use(express.json());
app.use('/api', admin);
const server = app.listen(0, async () => {
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const options = await (await fetch(base + '/login-options')).json();
  const pw = options.testLogin?.password ?? 'wrong';
  const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) });
  console.log(JSON.stringify({ options, loginStatus: login.status }));
  server.close();
  process.exit(0);
});
`;

function run(env: Record<string, string>): { options: { testLogin: { label: string; password: string } | null }; loginStatus: number } {
  const out = execFileSync('npx', ['tsx', '--input-type=module', '-e', SCRIPT], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '',
      ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), ADMIN_PASSWORD: 'real-admin', MCP_SECRET: 'x', HOOK_SECRET: 'x', GITHUB_TOKEN: 'x', CLAUDE_OAUTH_TOKEN: 'x',
      ...env,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return JSON.parse(out.trim().split('\n').pop()!);
}

const PREVIEW = { OPENPOCKET_ENV: 'preview', PREVIEW_ID: '7', DATABASE_URL: 'postgres://u:p@localhost/db' };

test('a preview with the secret offers the test login, and it signs in', () => {
  const r = run({ ...PREVIEW, PREVIEW_TEST_PASSWORD: 'preview-pw' });
  assert.deepEqual(r.options.testLogin, { label: 'Test user', password: 'preview-pw' });
  assert.equal(r.loginStatus, 200);
});

test('a preview without the secret still offers it (derived password), and it signs in', () => {
  const r = run(PREVIEW);
  assert.equal(r.options.testLogin?.label, 'Test user');
  assert.match(r.options.testLogin!.password, /^[0-9a-f]{32}$/);
  assert.equal(r.loginStatus, 200);
});

test('production and staging never offer it, even with the secret set', () => {
  for (const env of ['production', 'staging', 'viber-staging']) {
    for (const extra of [{ PREVIEW_TEST_PASSWORD: 'preview-pw' }, {}] as Record<string, string>[]) {
      const r = run({ OPENPOCKET_ENV: env, PREVIEW_ID: '7', DATABASE_URL: 'postgres://u:p@localhost/db', ...extra });
      assert.equal(r.options.testLogin, null, env);
      assert.equal(r.loginStatus, 401, env);
    }
  }
});
