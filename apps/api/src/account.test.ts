import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { accountView, disconnect, reconnected, revokeAllTokens, type AccountStore, type ConnectionRow } from './account.js';
import { sign } from './crypto.js';
import { packSession } from './githubapp.js';
import { redact } from './redact.js';
import { accountRoutes } from './routes/account.js';

const TOKEN = 'ghu_SECRETTOKEN1234567890abcdefgh';

function memory() {
  const conns: (ConnectionRow & { userId: number; token: string | null })[] = [
    { id: 1, userId: 1, provider: 'github', status: 'active', createdAt: '2026-01-01T00:00:00Z', revokedAt: null, token: TOKEN },
    { id: 2, userId: 1, provider: 'vercel', status: 'active', createdAt: '2026-01-02T00:00:00Z', revokedAt: null, token: 'vercel-pasted' },
    { id: 3, userId: 2, provider: 'github', status: 'active', createdAt: '2026-01-01T00:00:00Z', revokedAt: null, token: 'other-user-token' },
  ];
  const tasks = [{ id: 10, userId: 1, held: null as string | null }, { id: 20, userId: 2, held: null as string | null }];
  const audit: { userId: number; actor: string; action: string; detail: string }[] = [];
  const clientRevoked: number[] = [];
  const store: AccountStore = {
    async profile(u) { return u === 1 ? { login: 'alex', name: 'Alex', email: null, engineDefault: 'copilot' } : null; },
    async connections(u) { return conns.filter((c) => c.userId === u).map(({ token: _t, userId: _u, ...c }) => c); },
    async apiKey() { return { last4: '4321' }; },
    async accessToken(u, id) { return conns.find((c) => c.id === id && c.userId === u)?.token ?? null; },
    async revoke(u, id) { const c = conns.find((x) => x.id === id && x.userId === u && x.status === 'active'); if (!c) return false; c.status = 'revoked'; c.token = null; c.revokedAt = 'now'; return true; },
    async activeConnectionIds(u) { return conns.filter((c) => c.userId === u && c.status === 'active').map((c) => c.id); },
    async hold(u, p) { let n = 0; for (const t of tasks) if (t.userId === u && p === 'github' && !t.held) { t.held = p; n += 1; } return n; },
    async resume(u, p) { let n = 0; for (const t of tasks) if (t.userId === u && t.held === p) { t.held = null; n += 1; } return n; },
    async revokeClientTokens(u) { clientRevoked.push(u); },
    async audit(userId, actor, action, detail) { audit.push({ userId, actor, action, detail: redact(detail) }); },
    async recentAudit(u) { return audit.filter((a) => a.userId === u).map((a) => ({ action: a.action, detail: a.detail, at: '2026-01-01T00:00:00Z' })); },
  };
  return { store, conns, tasks, audit, clientRevoked };
}

test('the view lists every provider from data, the key status without a value, and no tokens', async () => {
  const m = memory();
  const v = (await accountView(m.store, 1))!;
  assert.deepEqual(v.connections.map((c) => [c.provider, c.status]), [['github', 'connected'], ['vercel', 'connected'], ['neon', 'not_connected']]);
  assert.deepEqual(v.engine.apiKey, { set: true, last4: '4321' });
  const text = JSON.stringify(v);
  assert.ok(!text.includes(TOKEN) && !text.includes('vercel-pasted'));
  assert.equal(await accountView(m.store, 99), null);
});

test('disconnect revokes at GitHub, deletes the tokens, pauses the tasks and audits without the token', async () => {
  const m = memory();
  const seen: string[] = [];
  const out = await disconnect(m.store, 1, 1, async (p, t) => { seen.push(`${p}:${t}`); });
  assert.deepEqual(out, { ok: true, paused: 1, providerRevoked: true });
  assert.deepEqual(seen, [`github:${TOKEN}`]);
  assert.equal(m.conns[0]!.token, null);
  assert.equal(m.conns[0]!.status, 'revoked');
  assert.equal(m.tasks[0]!.held, 'github');
  assert.equal(m.tasks[1]!.held, null, 'another user is untouched');
  assert.equal(m.conns[2]!.status, 'active');
  assert.ok(m.audit.length === 1 && !JSON.stringify(m.audit).includes(TOKEN));
});

test('a provider revoke that fails still deletes the local tokens; a pasted-token provider has no call', async () => {
  const m = memory();
  const bad = await disconnect(m.store, 1, 1, async () => { throw new Error(`boom ${TOKEN}`); });
  assert.equal(bad.ok, true);
  assert.equal(bad.providerRevoked, false);
  assert.equal(m.conns[0]!.token, null);
  assert.ok(!JSON.stringify(m.audit).includes(TOKEN), 'the provider error never reaches the audit');
  let called = 0;
  await disconnect(m.store, 1, 2, async () => { called += 1; });
  assert.equal(called, 0);
  assert.equal(m.conns[1]!.status, 'revoked');
});

test("one user cannot disconnect another's connection, nor one twice", async () => {
  const m = memory();
  assert.equal((await disconnect(m.store, 1, 3, async () => {})).ok, false);
  assert.equal(m.conns[2]!.status, 'active');
  assert.equal((await disconnect(m.store, 1, 1, async () => {})).ok, true);
  assert.equal((await disconnect(m.store, 1, 1, async () => {})).ok, false);
});

test('reconnecting resumes the held tasks', async () => {
  const m = memory();
  await disconnect(m.store, 1, 1, async () => {});
  assert.equal(await reconnected(m.store, 1, 'github'), 1);
  assert.equal(m.tasks[0]!.held, null);
  assert.equal(await reconnected(m.store, 1, 'github'), 0);
});

test('the kill switch revokes every connection and connector token of one user only', async () => {
  const m = memory();
  const out = await revokeAllTokens(m.store, 1, async () => {});
  assert.deepEqual(out, { connections: 2, paused: 1 });
  assert.deepEqual(m.clientRevoked, [1]);
  assert.deepEqual(m.conns.map((c) => c.status), ['revoked', 'revoked', 'active']);
  assert.ok(m.audit.some((a) => a.action === 'revoke_all'));
});

test('audit text never keeps a token value', () => {
  assert.ok(!redact(`connected with ${TOKEN}`).includes(TOKEN));
});

test('the page needs the session; disconnect needs the CSRF token', async () => {
  const m = memory();
  const web = express();
  web.use(accountRoutes({ store: m.store, providerRevoke: async () => {}, del: {} as never, enqueueDeletion: async () => {} }));
  const server = createServer(web).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/account`)).status, 401);
    const session = packSession(1);
    const cookie = `openpocket_gh_session=${encodeURIComponent(session)}`;
    const page = await fetch(`${base}/account`, { headers: { cookie } });
    const text = await page.text();
    assert.equal(page.status, 200);
    assert.match(text, /Connected accounts/);
    assert.match(text, /ends in 4321/);
    assert.ok(!text.includes(TOKEN));
    const post = (csrf: string) => fetch(`${base}/account/disconnect`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, connection: '1' }).toString() });
    assert.equal((await post('wrong')).status, 403);
    assert.equal(m.conns[0]!.status, 'active');
    assert.equal((await post(sign(`ghcsrf:${session}`))).status, 303);
    assert.equal(m.conns[0]!.status, 'revoked');
  } finally {
    server.close();
  }
});
