import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { ApiKeyError, type ApiKeyDeps } from './apikey.js';
import { profileKeyRoutes, type ProfileKeyDeps } from './routes/profilekey.js';
import { checkStart, monthlyHint, type Counts, type UserLimits } from './userlimits.js';
import { DEFAULT_LIMITS } from './userlimits.js';

const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ-1234';
const logs: string[] = [];

async function serve(opts: { multi?: boolean; signedIn?: boolean; keys?: boolean } = {}) {
  let last4: string | null = null;
  const saved: string[] = [];
  const d: ProfileKeyDeps = {
    userId: () => (opts.signedIn === false ? null : 7),
    multi: () => opts.multi !== false,
    keys: () => (opts.keys === false ? null : ({} as ApiKeyDeps)),
    last4: async () => last4,
    save: async (_k, _u, raw) => {
      if (raw.trim().startsWith('sk-ant-oat')) throw new ApiKeyError(400, 'That is a Claude subscription token');
      saved.push(raw.trim());
      last4 = raw.trim().slice(-4);
      return { last4, projects: [{ name: 'acme/shop', prUrl: null }] };
    },
    remove: async () => { last4 = null; return 1; },
  };
  const app = express();
  app.use(express.json());
  const r = express.Router();
  profileKeyRoutes(r, () => 7, d);
  app.use('/api', r);
  const server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/profile/coding-key`;
  const call = async (method: string, body?: unknown) => {
    const res = await fetch(base, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  };
  return { call, saved, close: () => server.close() };
}

test('save, replace and remove a key; only "set" and the last four come back, never the key', async () => {
  const s = await serve();
  try {
    assert.deepEqual(JSON.parse((await s.call('GET')).text), { available: true, set: false, last4: null });
    const put = await s.call('PUT', { key: KEY });
    assert.equal(put.status, 200);
    assert.ok(!put.text.includes(KEY), 'the key is not in the reply');
    assert.equal(JSON.parse(put.text).last4, '1234');
    const get = await s.call('GET');
    assert.ok(!get.text.includes(KEY));
    assert.deepEqual(JSON.parse(get.text), { available: true, set: true, last4: '1234' });
    const KEY2 = 'sk-ant-api03-ZYXWVUTSRQPONMLKJIHGFEDCBA-9999';
    assert.equal(JSON.parse((await s.call('PUT', { key: KEY2 })).text).last4, '9999');
    assert.deepEqual(JSON.parse((await s.call('DELETE')).text), { available: true, set: false, last4: null });
    assert.deepEqual(JSON.parse((await s.call('GET')).text), { available: true, set: false, last4: null });
  } finally { s.close(); }
});

test('a subscription token or an empty key is refused with a plain message that does not echo it', async () => {
  const s = await serve();
  try {
    const oat = 'sk-ant-oat01-' + 'a'.repeat(40);
    const r = await s.call('PUT', { key: oat });
    assert.equal(r.status, 400);
    assert.ok(!r.text.includes(oat));
    assert.equal((await s.call('PUT', { key: '  ' })).status, 400);
    assert.equal((await s.call('PUT', {})).status, 400);
  } finally { s.close(); }
});

test('single mode (or no GitHub App) offers no key field and refuses writes; signed-out is 401', async () => {
  const single = await serve({ multi: false });
  try {
    assert.deepEqual(JSON.parse((await single.call('GET')).text), { available: false, set: false, last4: null });
    assert.equal((await single.call('PUT', { key: KEY })).status, 404);
    assert.equal((await single.call('DELETE')).status, 404);
  } finally { single.close(); }
  const out = await serve({ signedIn: false });
  try { assert.equal((await out.call('GET')).status, 401); } finally { out.close(); }
});

test('the key is never logged: no console output holds it', async () => {
  const orig = console.error; console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
  const s = await serve();
  try { await s.call('PUT', { key: KEY }); } finally { s.close(); console.error = orig; }
  assert.ok(!logs.join('\n').includes(KEY));
});

test('with their own key a user is not stopped by the monthly free cap, every other limit stays', () => {
  const l: UserLimits = { ...DEFAULT_LIMITS };
  const c: Counts = { projects: 0, runningRuns: 0, tasksToday: 0, backlog: 0, openTasks: 0, prodDeploysLastHour: 0, monthlyTasks: l.monthlyTasks };
  assert.equal(checkStart(c, l, { backlog: false })?.name, 'monthly_cap');
  assert.equal(checkStart(c, l, { backlog: false, ownKey: true }), null);
  assert.equal(checkStart({ ...c, tasksToday: l.tasksPerDay }, l, { backlog: false, ownKey: true })?.name, 'tasks_per_day');
  assert.equal(checkStart({ ...c, openTasks: l.openTasks }, l, { backlog: false, ownKey: true })?.name, 'open_tasks');
  assert.ok(monthlyHint(Math.ceil(l.monthlyTasks * 0.8), l));
});

test('a ntfy topic that is short or has odd characters is refused before anything is stored', async () => {
  const { setTopic } = await import('./notifychannels.js');
  await assert.rejects(setTopic(7, 'short'), /12 to 64/);
  await assert.rejects(setTopic(7, 'has spaces in it ok'), /12 to 64/);
  await assert.rejects(setTopic(7, 'a'.repeat(65)), /12 to 64/);
});
