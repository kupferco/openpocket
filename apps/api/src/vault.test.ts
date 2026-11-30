import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { keyringFromEnv, open, rewrap, seal, sealVersion, type Keyring } from './vault.js';
import { redact } from './redact.js';
import { toSummary } from './repos/connections.js';

const k = () => randomBytes(32).toString('base64');
const ringOf = (current: number, keys: Record<number, string>): Keyring => ({
  current,
  keys: new Map(Object.entries(keys).map(([v, b]) => [Number(v), Buffer.from(b, 'base64')])),
});

test('vault: round trip, with a key-version prefix and a fresh data key each time', () => {
  const r = ringOf(1, { 1: k() });
  const a = seal('ghu_secretsecretsecretsecret1', 'c', r);
  assert.ok(a.startsWith('v1.'));
  assert.ok(!a.includes('secret'));
  assert.equal(open(a, 'c', r), 'ghu_secretsecretsecretsecret1');
  assert.notEqual(a, seal('ghu_secretsecretsecretsecret1', 'c', r));
});

test('vault: tampering, a wrong context and a wrong key are detected', () => {
  const r = ringOf(1, { 1: k() });
  const s = seal('token-value', 'row:1', r);
  const parts = s.split('.');
  for (const i of [3, 6]) {
    const p = [...parts];
    const b = Buffer.from(p[i]!, 'base64');
    b[0] = b[0]! ^ 1;
    p[i] = b.toString('base64');
    assert.throws(() => open(p.join('.'), 'row:1', r));
  }
  assert.throws(() => open(s, 'row:2', r));
  assert.throws(() => open(s, 'row:1', ringOf(1, { 1: k() })));
  assert.throws(() => open('v1.a.b', 'row:1', r), /Malformed/);
  // Changing the version prefix to one that is not held fails too.
  assert.throws(() => open(s.replace(/^v1/, 'v9'), 'row:1', r), /No key/);
});

test('vault: rotation re-wraps the data key under the new KEK and old keys can then go', () => {
  const old = k();
  const next = k();
  const before = ringOf(1, { 1: old });
  const s = seal('refresh-token', 'row:7', before);
  const during = ringOf(2, { 2: next, 1: old });
  assert.equal(open(s, 'row:7', during), 'refresh-token'); // old records still open
  const moved = rewrap(s, 'row:7', during);
  assert.equal(sealVersion(moved), 2);
  assert.equal(moved.split('.').slice(4).join('.'), s.split('.').slice(4).join('.')); // body untouched
  assert.equal(rewrap(moved, 'row:7', during), moved); // idempotent
  assert.equal(open(moved, 'row:7', ringOf(2, { 2: next })), 'refresh-token'); // old key retired
  assert.throws(() => open(moved, 'row:7', before));
  assert.equal(seal('x', '', during).startsWith('v2.'), true);
});

test('vault: keyring from env', () => {
  const a = k();
  const b = k();
  const r = keyringFromEnv({ ENCRYPTION_KEY: a, ENCRYPTION_KEY_VERSION: '2', ENCRYPTION_KEYS_OLD: `1:${b}` });
  assert.equal(r.current, 2);
  assert.deepEqual([...r.keys.keys()].sort(), [1, 2]);
  assert.throws(() => keyringFromEnv({ ENCRYPTION_KEY: 'AAAA' }), /32 bytes/);
  assert.throws(() => keyringFromEnv({ ENCRYPTION_KEY: a, ENCRYPTION_KEYS_OLD: `1:${b}`, ENCRYPTION_KEY_VERSION: '1' }), /repeats/);
});

test('redact: GitHub App, Vercel and Neon tokens', () => {
  const tokens = [
    'ghu_' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
    'ghs_' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
    'ghr_' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
    'vcp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
    'napi_' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
    'npg_' + 'a1B2c3D4e5F6',
  ];
  for (const t of tokens) {
    const out = redact(`failed calling with ${t} today`);
    assert.ok(!out.includes(t), t);
    assert.ok(out.includes('[redacted]'));
  }
});

test('no API or MCP response carries a token', () => {
  // The summary shape has no token field and no ciphertext.
  const s = toSummary({
    id: '1', user_id: '1', provider: 'github', external_id: 'x', scopes: null, status: 'active',
    expires_at: null, has_refresh: true, created_at: new Date(), revoked_at: null,
  });
  assert.ok(!/token|_enc|secret/i.test(Object.keys(s).filter((key) => key !== 'hasRefreshToken').join(',')));
  assert.equal(JSON.stringify(s).includes('_enc'), false);

  // Only the vault and its repo may name the encrypted columns; routes, MCP and
  // the other services must not read or return them.
  const dir = new URL('./', import.meta.url);
  const files = [
    ...readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => f),
    ...readdirSync(new URL('./routes/', import.meta.url)).map((f) => `routes/${f}`),
    ...readdirSync(new URL('./repos/', import.meta.url)).map((f) => `repos/${f}`),
  ].filter((f) => !['vault.ts', 'repos/connections.ts', 'schema.sql'].includes(f));
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.ok(!/access_token_enc|refresh_token_enc|readTokens/.test(src), `${f} touches provider tokens`);
  }
});
