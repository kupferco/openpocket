import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { csrfGuard } from './routes/admin.js';
import { oauthRoutes, bearerUser, challenge, resetAttempts } from './routes/oauth.js';
import { sha256, pkceChallenge, MemoryOAuthStore, registerProvider, unregisterProvider, authenticateBearer, ACCESS_TTL_MS, CLAUDE_REDIRECT_URIS } from './oauth.js';
import { registerBuiltInProviders } from './idp.js';

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(64);

async function boot(store = new MemoryOAuthStore()) {
  registerBuiltInProviders();
  // The stub provider: user 7 signs in with the word "open".
  registerProvider({ id: 'stub', label: 'Stub', fields: [{ name: 'word', label: 'Word', type: 'text' }], authenticate: async (i) => (i.word === 'open' ? 7 : null) });
  const app = express();
  app.use(express.json());
  app.use(oauthRoutes(store));
  app.all('/mcp', async (req, res) => {
    const id = await bearerUser(store, req);
    if (!id) return challenge(req, res);
    res.json({ userId: id.userId });
  });
  app.post('/api/thing', csrfGuard, (_req, res) => res.json({ ok: true }));
  const server: Server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { store, base, close: () => { server.close(); unregisterProvider('stub'); unregisterProvider('password'); } };
}

async function register(base: string, redirect = REDIRECT) {
  const res = await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) });
  return { res, body: (await res.json()) as any };
}

const authParams = (clientId: string, over: Record<string, string> = {}) => new URLSearchParams({
  client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', state: 'st1',
  code_challenge: pkceChallenge(VERIFIER), code_challenge_method: 'S256', ...over,
});

// GET /authorize, then POST the form like the browser does; returns the redirect Location.
async function signIn(base: string, clientId: string, creds: Record<string, string>, over: Record<string, string> = {}) {
  const p = authParams(clientId, over);
  const page = await fetch(`${base}/authorize?${p}`);
  const html = await page.text(); if (page.status !== 200) throw new Error(`authorize ${page.status}: ${html}`);
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
  const nonce = /openpocket_csrf=([^;]+)/.exec(page.headers.get('set-cookie')!)![1]!;
  const res = await fetch(`${base}/authorize`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `openpocket_csrf=${nonce}` },
    body: new URLSearchParams({ ...Object.fromEntries(p), csrf, ...creds }),
  });
  return { res, html };
}

const token = (base: string, body: Record<string, string>) =>
  fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });

async function fullFlow(base: string) {
  const { body: client } = await register(base);
  const { res } = await signIn(base, client.client_id, { provider: 'stub', word: 'open' });
  assert.equal(res.status, 303);
  const loc = new URL(res.headers.get('location')!);
  assert.equal(`${loc.origin}${loc.pathname}`, REDIRECT);
  assert.equal(loc.searchParams.get('state'), 'st1');
  const code = loc.searchParams.get('code')!;
  const t = await token(base, { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER });
  return { client, code, t, tokens: (await t.json()) as any };
}

test('metadata documents point at each other', async () => {
  const { base, close } = await boot();
  try {
    const pr = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json() as any;
    assert.equal(pr.resource, `${base}/mcp`);
    assert.deepEqual(pr.authorization_servers, [base]);
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json() as any;
    assert.equal(as.token_endpoint, `${base}/oauth/token`);
    assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
    assert.ok(as.registration_endpoint);
  } finally { close(); }
});

test('code + PKCE + refresh flow, tokens bound to the user and stored hashed', async () => {
  const { store, base, close } = await boot();
  try {
    const { tokens } = await fullFlow(base);
    assert.equal(tokens.token_type, 'Bearer');
    assert.equal(tokens.expires_in, 3600);
    // Only hashes are stored.
    assert.ok(store.tokens.has(sha256(tokens.access_token)));
    assert.ok(![...store.tokens.keys(), ...store.codes.keys()].some((k) => k.startsWith('opat_') || k.startsWith('oprt_') || k.startsWith('opac_')));
    // The bearer works on /mcp and carries the user.
    const ok = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${tokens.access_token}` } });
    assert.deepEqual(await ok.json(), { userId: 7 });
    // Without a token: a challenge pointing at the metadata.
    const no = await fetch(`${base}/mcp`);
    assert.equal(no.status, 401);
    assert.match(no.headers.get('www-authenticate')!, /resource_metadata=".*oauth-protected-resource"/);
    // Refresh rotates.
    const clientId = [...store.clients.keys()][0]!;
    const r = await token(base, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    assert.equal(r.status, 200);
    const next = (await r.json()) as any;
    assert.notEqual(next.refresh_token, tokens.refresh_token);
    assert.notEqual(next.access_token, tokens.access_token);
  } finally { close(); }
});

test('reuse of a refresh token revokes the whole family', async () => {
  const { store, base, close } = await boot();
  try {
    const { tokens, client } = await fullFlow(base);
    const rotated = (await (await token(base, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id })).json()) as any;
    // The old refresh token comes back: refused, and the new tokens die too.
    const reuse = await token(base, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(reuse.status, 400);
    assert.equal(((await reuse.json()) as any).error, 'invalid_grant');
    assert.equal(await authenticateBearer(store, rotated.access_token), null);
    assert.equal(await authenticateBearer(store, tokens.access_token), null);
    const again = await token(base, { grant_type: 'refresh_token', refresh_token: rotated.refresh_token, client_id: client.client_id });
    assert.equal(again.status, 400);
  } finally { close(); }
});

test('an authorization code works once; replaying it revokes what it issued', async () => {
  const { store, base, close } = await boot();
  try {
    const { code, client, tokens } = await fullFlow(base);
    const replay = await token(base, { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER });
    assert.equal(replay.status, 400);
    assert.equal(await authenticateBearer(store, tokens.access_token), null);
  } finally { close(); }
});

test('PKCE: wrong verifier, missing challenge and plain method are refused', async () => {
  const { base, close } = await boot();
  try {
    const { body: client } = await register(base);
    const { res } = await signIn(base, client.client_id, { provider: 'stub', word: 'open' });
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    const bad = await token(base, { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: 'x'.repeat(64) });
    assert.equal(bad.status, 400);
    for (const over of [{ code_challenge: "" }, { code_challenge_method: "plain" }] as Record<string, string>[]) {
      const page = await fetch(`${base}/authorize?${authParams(client.client_id, over)}`);
      assert.equal(page.status, 400);
    }
  } finally { close(); }
});

test('redirect URIs are matched strictly, at registration and at /authorize', async () => {
  const { base, close } = await boot();
  try {
    for (const bad of ['https://evil.example/cb', `${REDIRECT}/`, `${REDIRECT}?x=1`, 'https://claude.ai.evil.example/api/mcp/auth_callback', 'http://claude.ai/api/mcp/auth_callback']) {
      const { res } = await register(base, bad);
      assert.equal(res.status, 400, bad);
    }
    for (const ok of CLAUDE_REDIRECT_URIS) assert.equal((await register(base, ok)).res.status, 201);
    const { body: client } = await register(base);
    const page = await fetch(`${base}/authorize?${authParams(client.client_id, { redirect_uri: 'https://evil.example/cb' })}`, { redirect: 'manual' });
    assert.equal(page.status, 400);
    const unknown = await fetch(`${base}/authorize?${authParams('nope')}`, { redirect: 'manual' });
    assert.equal(unknown.status, 400);
  } finally { close(); }
});

test('wrong credentials show the page again; a missing CSRF token is refused', async () => {
  const { base, close } = await boot();
  resetAttempts();
  try {
    const { body: client } = await register(base);
    const bad = await signIn(base, client.client_id, { provider: 'stub', word: 'nope' });
    assert.equal(bad.res.status, 401);
    const p = authParams(client.client_id);
    const noCsrf = await fetch(`${base}/authorize`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...Object.fromEntries(p), provider: 'stub', word: 'open', csrf: 'forged' }),
    });
    assert.equal(noCsrf.status, 403);
  } finally { close(); }
});

test('single mode: the admin password signs in as user 1', async () => {
  const { base, close } = await boot();
  try {
    const { body: client } = await register(base);
    const { res } = await signIn(base, client.client_id, { provider: 'password', password: 'x' }); // ADMIN_PASSWORD=x in the test env
    assert.equal(res.status, 303);
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    const t = (await (await token(base, { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER })).json()) as any;
    const who = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${t.access_token}` } });
    assert.deepEqual(await who.json(), { userId: 1 });
  } finally { close(); }
});

test('access tokens expire after an hour; deactivated users lose access', async () => {
  const { store, base, close } = await boot();
  try {
    const { tokens } = await fullFlow(base);
    const row = store.tokens.get(sha256(tokens.access_token))!;
    assert.ok(Math.abs(row.expiresAt - Date.now() - ACCESS_TTL_MS) < 5000);
    assert.deepEqual(await authenticateBearer(store, tokens.access_token), { userId: 7 });
    store.inactive.add(7);
    assert.equal(await authenticateBearer(store, tokens.access_token), null);
    store.inactive.delete(7);
    row.expiresAt = Date.now() - 1;
    assert.equal(await authenticateBearer(store, tokens.access_token), null);
  } finally { close(); }
});

test('revocation endpoint kills the family; garbage bearer values are refused', async () => {
  const { store, base, close } = await boot();
  try {
    const { tokens } = await fullFlow(base);
    const res = await fetch(`${base}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token }) });
    assert.equal(res.status, 200);
    assert.equal(await authenticateBearer(store, tokens.access_token), null);
    assert.equal(await authenticateBearer(store, 'opat_made-up'), null);
    assert.equal(await authenticateBearer(store, 'whatever'), null);
  } finally { close(); }
});

test('CSRF guard refuses cross-site writes with cookies, allows same-site and header-less', async () => {
  const { base, close } = await boot();
  try {
    const host = new URL(base).host;
    const post = (h: Record<string, string>) => fetch(`${base}/api/thing`, { method: 'POST', headers: h });
    assert.equal((await post({ origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ referer: 'https://evil.example/page' })).status, 403);
    assert.equal((await post({ origin: 'null' })).status, 403);
    assert.equal((await post({ origin: `http://${host}` })).status, 200);
    assert.equal((await post({})).status, 200);
  } finally { close(); }
});
