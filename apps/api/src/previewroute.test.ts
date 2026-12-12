import test from 'node:test';
import assert from 'node:assert/strict';
import { ROUTE_PROVIDERS, cleanOrigin, gateRedirect, previewSigningKey, resolveRoute, rewriteLocation, rewriteSetCookie, routeHost, routeSecret, signLookup, startingPage, stripFrameAncestors, stripGateCookie, switcherPage, targetOf, verifyLookup, workerUsageAlert, type RouteRow } from './previewroute.js';
import { signPreviewToken, verifyPreviewToken } from './previewaddress.js';

const D = 'preview.example.com';
const row = (o: Partial<RouteRow>): RouteRow => ({ host: routeHost('op', 12, D), projectId: 3, label: 'op', number: 12, provider: 'cloudrun', machineHost: null, targetUrl: 'https://viber-preview-12-abc.a.run.app', up: true, ...o });

test('OP #798 the link is computed from names: task and feature shapes', () => {
  assert.equal(routeHost('op', 12, D), 't12--op.preview.example.com');
  assert.equal(routeHost('op', 100_000_082, D), 'f82--op.preview.example.com');
});

test('OP #798 a version resolves to a machine or an https origin, the same shape either way', () => {
  const cloud = resolveRoute('t12--op.preview.example.com', D, [row({})]);
  assert.deepEqual(cloud.status === 'ok' && cloud.target, { kind: 'url', origin: 'https://viber-preview-12-abc.a.run.app' });
  const m = resolveRoute('t12--op.preview.example.com', D, [row({ provider: 'machine', machineHost: 'mac-1.preview.example.com', targetUrl: null })]);
  assert.deepEqual(m.status === 'ok' && m.target, { kind: 'machine', host: 'mac-1.preview.example.com' });
  // moving it is only a different row; the host asked for is the same
  assert.equal(cloud.status === 'ok' && cloud.host, m.status === 'ok' && m.host);
});

test('OP #798 not up or no usable target is starting; unknown hosts are unknown', () => {
  assert.equal(resolveRoute('t12--op.preview.example.com', D, [row({ up: false })]).status, 'starting');
  assert.equal(resolveRoute('t12--op.preview.example.com', D, [row({ targetUrl: 'http://x.run.app' })]).status, 'starting');
  assert.equal(resolveRoute('t99--op.preview.example.com', D, [row({})]).status, 'unknown');
  assert.equal(resolveRoute('t12--zz.preview.example.com', D, [row({})]).status, 'unknown');
  assert.equal(resolveRoute('evil.com', D, [row({})]).status, 'unknown');
});

test('OP #798 targets: https only, no private or local names, every provider is listed', () => {
  assert.equal(cleanOrigin('https://app.vercel.app/x?y'), 'https://app.vercel.app');
  for (const u of ['http://a.com', 'https://localhost', 'https://127.0.0.1', 'https://10.0.0.1', 'https://u:p@a.com', 'https://a.internal', 'nope', null]) assert.equal(cleanOrigin(u as string), null, String(u));
  assert.deepEqual([...ROUTE_PROVIDERS], ['machine', 'cloudrun', 'vercel']);
  assert.equal(targetOf({ provider: 'vercel', machineHost: null, targetUrl: 'https://p.vercel.app' })?.kind, 'url');
});

test('OP #798 the switcher lists the project\'s versions from the rows, newest first, with no target needed', () => {
  const rows = [row({}), row({ host: routeHost('op', 13, D), number: 13, up: false, title: 'Other' }), row({ host: routeHost('op', 100_000_005, D), number: 100_000_005 })];
  const a = resolveRoute('op.preview.example.com', D, rows);
  assert.equal(a.status, 'switcher');
  if (a.status !== 'switcher') return;
  assert.deepEqual(a.versions.map((v) => v.title), ['Feature 5', 'Other', 'Task 12']);
  const html = switcherPage(a, { task: 'OP-12' });
  assert.match(html, /<option value="t12--op\.preview\.example\.com" selected>/);
  assert.match(html, /Other \(starting\)/);
  assert.match(switcherPage(a, { task: 'OP-F5' }), /value="f5--op\.preview\.example\.com" selected/);
  assert.equal(resolveRoute('nobody.preview.example.com', D, rows).status, 'unknown');
});

test('OP #798 starting page retries by itself', () => assert.match(startingPage('op', 12), /http-equiv="refresh"/));

test('OP #798 the signed lookup: right secret, fresh, same host', () => {
  const secret = routeSecret('master');
  const s = signLookup(secret, 'a.x.com', 1_000_000_000_000);
  assert.ok(verifyLookup(secret, 'a.x.com', s.ts, s.sig, 1_000_000_000_000 + 1000));
  assert.ok(!verifyLookup(secret, 'b.x.com', s.ts, s.sig, 1_000_000_000_000));
  assert.ok(!verifyLookup(routeSecret('other'), 'a.x.com', s.ts, s.sig, 1_000_000_000_000));
  assert.ok(!verifyLookup(secret, 'a.x.com', s.ts, s.sig, 1_000_000_000_000 + 10 * 60_000));
  assert.ok(!verifyLookup('', 'a.x.com', s.ts, s.sig));
  assert.notEqual(previewSigningKey('master'), routeSecret('master'));
  assert.notEqual(previewSigningKey('master'), 'master');
});

test('OP #798 the derived key signs and checks the preview token', () => {
  const k = previewSigningKey('master');
  const t = signPreviewToken(k, { k: 'pv', m: 0, p: 3, u: 1, exp: Date.now() + 1000 });
  assert.equal(verifyPreviewToken(k, t)?.p, 3);
  assert.equal(verifyPreviewToken('master', t), null);
});

test('OP #798 response rewriting: Location, cookie Domain, gate cookie, framing', () => {
  const t = { kind: 'url', origin: 'https://svc-abc.a.run.app' } as const;
  assert.equal(rewriteLocation('https://svc-abc.a.run.app/login?x=1', t, 't12--op.p.com'), 'https://t12--op.p.com/login?x=1');
  assert.equal(rewriteLocation('/login', t, 't12--op.p.com'), '/login');
  assert.equal(rewriteLocation('https://other.com/', t, 't12--op.p.com'), 'https://other.com/');
  assert.equal(rewriteSetCookie('sid=1; Path=/; Domain=svc-abc.a.run.app; HttpOnly', 't12--op.p.com'), 'sid=1; Path=/; Domain=t12--op.p.com; HttpOnly');
  assert.equal(rewriteSetCookie('sid=1; Path=/', 't12--op.p.com'), 'sid=1; Path=/');
  assert.equal(stripGateCookie('a=1; op_preview=zzz; b=2'), 'a=1; b=2');
  assert.equal(stripGateCookie('op_preview=zzz'), null);
  assert.equal(stripFrameAncestors("default-src 'self'; frame-ancestors 'none'"), "default-src 'self'");
  assert.equal(stripFrameAncestors("frame-ancestors 'none'"), null);
});

test('OP #798 no cookie goes to the app to sign in', () => {
  const u = new URL(gateRedirect('https://app.p.com', 3, 't12--op.p.com', '/x'));
  assert.equal(u.pathname, '/api/projects/3/preview-open');
  assert.equal(u.searchParams.get('task'), '12');
  assert.equal(new URL(gateRedirect('https://app.p.com', 3, 'f5--op.p.com', '/')).searchParams.get('task'), 'F5');
});

test('OP #798 the Workers free plan alerts at 60 percent of the daily cap, never before', () => {
  assert.equal(workerUsageAlert(59_999), null);
  assert.match(workerUsageAlert(60_000) ?? '', /60%/);
  assert.match(workerUsageAlert(100_000) ?? '', /paid/);
});

test('OP #799: a reported address finds its provider by the registry, Vercel gets the bypass header', async () => {
  const { providerOfUrl, targetHeaders, vercelBypassSecret, VERCEL_BYPASS_HEADER, resolveRoute: rr } = await import('./previewroute.js');
  assert.equal(providerOfUrl('https://viber-preview-12-abc.a.run.app'), 'cloudrun');
  assert.equal(providerOfUrl('https://app-git-feat-x-team.vercel.app/x'), 'vercel');
  assert.equal(providerOfUrl('https://example.com'), null);
  assert.equal(providerOfUrl('http://x.vercel.app'), null);
  const s = vercelBypassSecret('master', 7);
  assert.equal(s.length, 32);
  assert.notEqual(s, vercelBypassSecret('master', 8));
  assert.deepEqual(targetHeaders('vercel', s), { [VERCEL_BYPASS_HEADER]: s });
  assert.deepEqual(targetHeaders('cloudrun', s), {});
  const a = rr('t5--op.p.example.com', 'p.example.com', [{ host: 't5--op.p.example.com', projectId: 1, label: 'op', number: 5, provider: 'vercel', machineHost: null, targetUrl: 'https://a.vercel.app', up: true, headers: targetHeaders('vercel', s) }]);
  assert.equal(a.status === 'ok' && a.headers?.[VERCEL_BYPASS_HEADER], s);
});
