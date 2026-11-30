import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FetchLike } from './spikehttp.js';
import { VercelApi } from './vercelapi.js';
import { instructionsFor, isApex, normalizeDomain, recheckDelayMs, recheckDomain, removeCustomDomain, setCustomDomain } from './domains.js';

interface Call { method: string; url: string; body?: any }
function fake(opts: { verified?: Record<string, boolean>; addStatus?: number } = {}) {
  const calls: Call[] = [];
  const verified = { ...(opts.verified ?? {}) };
  const f: FetchLike = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, url, body });
    const ok = (b: unknown) => ({ status: 200, ok: true, text: async () => JSON.stringify(b) });
    if (init.method === 'POST' && /\/domains/.test(url)) return opts.addStatus ? { status: opts.addStatus, ok: false, text: async () => '{}' } : ok({});
    if (init.method === 'DELETE') return ok({});
    const host = decodeURIComponent((url.match(/\/(?:domains|v6\/domains)\/([^/?]+)/) ?? [])[1] ?? '');
    if (/\/v9\/projects\/prj_1\/domains\//.test(url)) return ok({ verified: verified[host] ?? false, verification: verified[host] ? [] : [{ type: 'TXT', domain: '_vercel.example.com', value: 'vc-domain-verify=abc' }] });
    if (/\/v6\/domains\//.test(url)) return ok({ misconfigured: !(verified[host] ?? false), recommendedCNAME: [{ rank: 1, value: 'abc.vercel-dns-017.com.' }], recommendedIPv4: [{ rank: 1, value: ['76.76.21.21'] }] });
    return { status: 404, ok: false, text: async () => '{}' };
  };
  const saved: any[] = [];
  return { api: new VercelApi('tok-tok-tok', undefined, f), calls, saved, store: { save: async (p: any) => { saved.push(p); } }, verified };
}
const t = { vercelProjectId: 'prj_1' };

test('normalizes and rejects domains', () => {
  assert.equal(normalizeDomain(' HTTPS://WWW.Example.com/path '), 'www.example.com');
  assert.throws(() => normalizeDomain('not a domain'));
  assert.throws(() => normalizeDomain('my-app.vercel.app'), /own domain/);
  assert.equal(isApex('example.com'), true);
  assert.equal(isApex('example.co.uk'), true);
  assert.equal(isApex('www.example.com'), false);
});

test('pending, CNAME case for www: plain words', async () => {
  const v = fake();
  const r = await setCustomDomain(v.api, v.store, t, { domain: 'www.example.com' });
  assert.equal(r.state, 'pending');
  assert.ok(r.instructions.some((i) => i.type === 'CNAME' && i.name === 'www' && i.value === 'abc.vercel-dns-017.com.'));
  assert.match(r.message, /Add this record at your domain provider: type CNAME, name www, value abc\.vercel-dns-017\.com\./);
  assert.equal(v.saved[0]!.state, 'pending');
  assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ name: 'www.example.com' }]);
});

test('A case for the bare domain, with optional staging subdomain on the main branch', async () => {
  const v = fake();
  const r = await setCustomDomain(v.api, v.store, t, { domain: 'example.com', staging: true });
  assert.equal(r.stagingSubdomain, 'staging.example.com');
  assert.match(r.message, /type A, name @.*value 76\.76\.21\.21/);
  assert.ok(r.instructions.some((i) => i.type === 'CNAME' && i.name === 'staging'));
  assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ name: 'example.com' }, { name: 'staging.example.com', gitBranch: 'main' }]);
  assert.equal(v.saved[0]!.stagingSubdomain, 'staging.example.com');
});

test('verified: no instructions', async () => {
  const v = fake({ verified: { 'www.example.com': true } });
  const r = await setCustomDomain(v.api, v.store, t, { domain: 'www.example.com' });
  assert.equal(r.state, 'verified');
  assert.deepEqual(r.instructions, []);
});

test('error: Vercel refuses the domain', async () => {
  const v = fake({ addStatus: 400 });
  const r = await setCustomDomain(v.api, v.store, t, { domain: 'www.example.com' });
  assert.equal(r.state, 'error');
  assert.match(r.message, /could not add www\.example\.com/);
  assert.equal(v.saved[0]!.state, 'error');
});

test('already on the project (409) is fine', async () => {
  const v = fake({ addStatus: 409 });
  const r = await setCustomDomain(v.api, v.store, t, { domain: 'www.example.com' });
  assert.equal(r.state, 'pending');
});

test('recheck notifies once when it turns verified', async () => {
  const v = fake(); const sent: string[] = [];
  const o = { domain: 'www.example.com', previous: 'pending' as const, notify: async (m: string) => { sent.push(m); } };
  assert.equal((await recheckDomain(v.api, v.store, t, o)).state, 'pending');
  assert.deepEqual(sent, []);
  v.verified['www.example.com'] = true;
  assert.equal((await recheckDomain(v.api, v.store, t, o)).state, 'verified');
  assert.equal(sent.length, 1);
  await recheckDomain(v.api, v.store, t, { ...o, previous: 'verified' });
  assert.equal(sent.length, 1);
});

test('removal deletes the domain and clears the stored state', async () => {
  const v = fake();
  const r = await removeCustomDomain(v.api, v.store, t, { domain: 'example.com', stagingSubdomain: 'staging.example.com' });
  assert.deepEqual(v.calls.filter((c) => c.method === 'DELETE').map((c) => decodeURIComponent(c.url.split('/domains/')[1]!.split('?')[0]!)), ['example.com', 'staging.example.com']);
  assert.deepEqual(v.saved[0], { customDomain: null, state: null, stagingSubdomain: null, instructions: null });
  assert.match(r.message, /DNS records are untouched/);
});

test('instructions fall back to Vercel defaults and recheck backs off', () => {
  const s = { verified: false, misconfigured: true, verification: [], cname: null, ipv4: null };
  assert.equal(instructionsFor('example.com', s)[0]!.value, '76.76.21.21');
  assert.equal(instructionsFor('www.example.com', s)[0]!.value, 'cname.vercel-dns.com');
  assert.equal(recheckDelayMs(0), 60_000);
  assert.equal(recheckDelayMs(20), 30 * 60_000);
});
