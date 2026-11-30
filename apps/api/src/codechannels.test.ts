import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { config } from './config.js';
import { sendCodePush } from './notify.js';

const c = config as Record<string, unknown>;
const realFetch = globalThis.fetch;
const realErr = console.error;
let calls: { url: string; body: string }[] = [];
let resendStatus = 200;
const logs: string[] = [];
const row = (email: string | null) => ({ rows: [{ ntfy_topic: 'topic1', email, whatsapp: null, enhanced_security: true }] });

beforeEach(() => {
  calls = [];
  resendStatus = 200;
  logs.length = 0;
  console.error = (...a: unknown[]) => void logs.push(a.join(' '));
  c.mode = 'single';
  c.ntfyTopic = 'topic1';
  c.resendApiKey = 're_test';
  c.notifyFrom = 'OpenPocket <no-reply@example.com>';
  globalThis.fetch = (async (url: string, init: { body: unknown }) => {
    calls.push({ url: String(url), body: String(init.body) });
    return new Response('{}', { status: String(url).includes('resend') ? resendStatus : 200 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realErr;
  c.resendApiKey = undefined;
  c.notifyFrom = undefined;
  c.mode = 'single';
});

test('single mode sends the code through ntfy and needs no email setup', async () => {
  c.resendApiKey = undefined;
  assert.equal(await sendCodePush('t', 'b', undefined, null, '4821'), 'ntfy');
  assert.match(calls[0]!.url, /topic1/);
  assert.equal(calls.length, 1);
});

test('multi mode sends the code by email through Resend', async (t) => {
  c.mode = 'multi';
  const { pool } = await import('./db.js');
  t.mock.method(pool, 'query', async () => row('me@example.com'));
  assert.equal(await sendCodePush('Code: 4821', 'body', undefined, 7, '4821'), 'email');
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.url, /api\.resend\.com/);
  assert.deepEqual(JSON.parse(calls[0]!.body).to, ['me@example.com']);
});

test('a Resend failure falls back to ntfy with a notice and logs no code or address', async (t) => {
  c.mode = 'multi';
  resendStatus = 500;
  const { pool } = await import('./db.js');
  t.mock.method(pool, 'query', async () => row('me@example.com'));
  assert.equal(await sendCodePush('t', 'body', undefined, 7, '4821'), 'ntfy');
  assert.match(calls[1]!.url, /topic1/);
  assert.match(calls[1]!.body, /email didn't go through/);
  assert.doesNotMatch(logs.join(' '), /4821|me@example/);
});

test('no saved email or no Resend setup falls back to ntfy with a notice', async (t) => {
  c.mode = 'multi';
  const { pool } = await import('./db.js');
  t.mock.method(pool, 'query', async () => row(null));
  assert.equal(await sendCodePush('t', 'body', undefined, 7, '4821'), 'ntfy');
  assert.match(calls[0]!.body, /no email address/);
  calls = [];
  c.resendApiKey = undefined;
  t.mock.method(pool, 'query', async () => row('me@example.com'));
  assert.equal(await sendCodePush('t', 'body', undefined, 7, '4821'), 'ntfy');
  assert.match(calls[0]!.body, /isn't set up/);
});
