import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertHosted, hostedProblems, assertEnv, databaseModeProblem, envProblems, patCreationUrl, resolveMode } from './modeguard.js';

const SINGLE = { ADMIN_PASSWORD: 'a', MCP_SECRET: 'm', GITHUB_TOKEN: 'g', CLAUDE_OAUTH_TOKEN: 't' };

test('mode: single is the default, unknown values are refused', () => {
  assert.equal(resolveMode(undefined), 'single');
  assert.equal(resolveMode(''), 'single');
  assert.equal(resolveMode('multi'), 'multi');
  assert.throws(() => resolveMode('hosted'), /single.*multi/);
});

test('single: a plain instance with no GitHub App boots', () => {
  assert.deepEqual(envProblems('single', SINGLE), []);
  assert.deepEqual(envProblems('single', { ...SINGLE, CLAUDE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: 'k' }), []);
  assert.deepEqual(envProblems('single', { ...SINGLE, CLAUDE_OAUTH_TOKEN: '', DEFAULT_ENGINE: 'copilot' }), []);
});

test('single: needs a token, an engine and the admin settings; refuses hosted-only settings', () => {
  assert.match(envProblems('single', { ...SINGLE, GITHUB_TOKEN: '' }).join(), /GITHUB_TOKEN/);
  assert.match(envProblems('single', { ...SINGLE, CLAUDE_OAUTH_TOKEN: '' }).join(), /No coding engine/);
  assert.match(envProblems('single', { ...SINGLE, ADMIN_PASSWORD: '' }).join(), /ADMIN_PASSWORD/);
  assert.match(envProblems('single', { ...SINGLE, GITHUB_SIGNIN_CLIENT_ID: 'x' }).join(), /hosted/);
  assert.throws(() => assertEnv('single', { ...SINGLE, TWILIO_AUTH_TOKEN: 'x' }), /will not start in single mode/);
});

test('multi: refuses single-only settings and subscription tokens', () => {
  assert.deepEqual(envProblems('multi', {}), []);
  assert.match(envProblems('multi', { CLAUDE_OAUTH_TOKEN: 'x' }).join(), /single-user/);
  assert.match(envProblems('multi', { NTFY_TOPIC: 'x' }).join(), /NTFY_TOPIC/);
  assert.match(envProblems('multi', { ALLOW_SUBSCRIPTION_TOKEN: 'true' }).join(), /never accepts/);
});

const HOSTED = { PUBLIC_URL: 'https://x.vercel.app', GITHUB_APP_ID: '1', GITHUB_APP_SLUG: 's', GITHUB_APP_CLIENT_ID: 'c', GITHUB_APP_CLIENT_SECRET: 'cs', GITHUB_APP_PRIVATE_KEY: 'k', GITHUB_WEBHOOK_SECRET: 'w', STARTER_TEMPLATE: 'o/starter' };

test('hosted: a complete configuration boots, each gap is named', () => {
  assert.deepEqual(hostedProblems(HOSTED), []);
  assert.match(hostedProblems({ ...HOSTED, PUBLIC_URL: '' }).join(), /PUBLIC_URL is missing/);
  assert.match(hostedProblems({ ...HOSTED, PUBLIC_URL: 'http://x.example' }).join(), /https/);
  assert.match(hostedProblems({ ...HOSTED, GITHUB_APP_PRIVATE_KEY: '', GITHUB_APP_ID: ' ' }).join(), /GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY are not set/);
  assert.match(hostedProblems({ ...HOSTED, GITHUB_WEBHOOK_SECRET: '' }).join(), /GITHUB_WEBHOOK_SECRET/);
  assert.match(hostedProblems({ ...HOSTED, STARTER_TEMPLATE: '' }).join(), /STARTER_TEMPLATE/);
  assert.throws(() => assertHosted({}), /not fully configured/);
});

test('database mode: recorded mode must match, and a single database holds only user 1', () => {
  assert.equal(databaseModeProblem('single', null, [1]), null);
  assert.equal(databaseModeProblem('single', 'single', [1]), null);
  assert.equal(databaseModeProblem('multi', 'multi', [1, 2, 3]), null);
  assert.match(databaseModeProblem('multi', 'single', [1]) ?? '', /cannot be switched/);
  assert.match(databaseModeProblem('single', 'multi', [1]) ?? '', /cannot be switched/);
  assert.match(databaseModeProblem('single', null, [1, 7]) ?? '', /more than one user/);
});

test('PAT link is pre-filled with every permission', () => {
  const u = new URL(patCreationUrl());
  assert.equal(u.origin + u.pathname, 'https://github.com/settings/personal-access-tokens/new');
  for (const k of ['contents', 'pull_requests', 'actions', 'secrets', 'actions_variables', 'workflows']) assert.equal(u.searchParams.get(k), 'write');
  assert.equal(u.searchParams.get('metadata'), 'read');
});

import { spawnSync } from 'node:child_process';
test('config refuses to load when the environment mixes the modes', () => {
  const base = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', DATABASE_URL: 'postgres://u:p@localhost/db', ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), ADMIN_PASSWORD: 'a', MCP_SECRET: 'm', HOOK_SECRET: 'h', GITHUB_TOKEN: 'g', CLAUDE_OAUTH_TOKEN: 't' };
  const load = (extra: Record<string, string>) => spawnSync('npx', ['tsx', '--input-type=module', '-e', "await import('./src/config.ts')"], { cwd: new URL('..', import.meta.url).pathname, env: { ...base, ...extra }, encoding: 'utf8' });
  assert.equal(load({}).status, 0);
  assert.match(load({ TWILIO_AUTH_TOKEN: 'x' }).stderr, /will not start in single mode/);
  assert.match(load({ OPENPOCKET_MODE: 'multi' }).stderr, /will not start in multi mode/);
  assert.match(load({ OPENPOCKET_MODE: 'multi' }).stderr, /will not start in multi mode/);
  assert.match(load({ OPENPOCKET_MODE: 'multi', OPENPOCKET_ENV: 'production', CLAUDE_OAUTH_TOKEN: '' }).stderr, /Hosted OpenPocket is not fully configured/);
  assert.equal(load({ OPENPOCKET_MODE: 'multi', OPENPOCKET_ENV: 'preview', PREVIEW_ID: '1', CLAUDE_OAUTH_TOKEN: '' }).status, 0);
  assert.match(load({ OPENPOCKET_MODE: 'bogus' }).stderr, /must be "single" or "multi"/);
});

test('preview: boots with only what .openpocket/dev.sh sets (no GitHub token, no engine)', () => {
  const devSh = { OPENPOCKET_ENV: 'preview', ADMIN_PASSWORD: 'preview', MCP_SECRET: 'preview-mcp-secret', ENCRYPTION_KEY: 'k', HOOK_SECRET: 'h' };
  assert.deepEqual(envProblems('single', devSh), []);
  assert.doesNotThrow(() => assertEnv('single', devSh));
  // Only previews are exempt, and the other checks still hold.
  assert.match(envProblems('single', { ...devSh, OPENPOCKET_ENV: 'production' }).join(), /GITHUB_TOKEN/);
  assert.match(envProblems('single', { ...devSh, OPENPOCKET_ENV: undefined }).join(), /No coding engine/);
  assert.match(envProblems('single', { ...devSh, ADMIN_PASSWORD: '' }).join(), /ADMIN_PASSWORD/);
});
