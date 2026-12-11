import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, type WorkerEnv } from './previewworker.js';
import { previewSigningKey, routeHost, routeSecret, verifyLookup, type RouteRow } from './previewroute.js';
import { signPreviewToken } from './previewaddress.js';

const D = 'p.example.com';
const KEY = previewSigningKey('master');
const env: WorkerEnv = { APP_URL: 'https://app.p.example.com', DOMAIN: D, ROUTE_SECRET: routeSecret('master'), SIGNING_KEY: KEY };
const rows: RouteRow[] = [
  { host: routeHost('op', 12, D), projectId: 3, label: 'op', number: 12, provider: 'cloudrun', machineHost: null, targetUrl: 'https://svc-12.a.run.app', up: true },
  { host: routeHost('op', 13, D), projectId: 3, label: 'op', number: 13, provider: 'machine', machineHost: 'mac-1.p.example.com', targetUrl: null, up: true },
  { host: routeHost('op', 14, D), projectId: 3, label: 'op', number: 14, provider: 'cloudrun', machineHost: null, targetUrl: null, up: false },
];
const cookie = (p = 3) => `op_preview=${signPreviewToken(KEY, { k: 'pv', m: 0, p, u: 1, exp: Date.now() + 60_000 })}`;
const seen: { url: string; headers: Headers }[] = [];
const fakeFetch = (upstream: (r: Request) => Response) => (async (input: RequestInfo | URL, init?: RequestInit) => {
  const r = new Request(input as string, init);
  const u = new URL(r.url);
  if (u.origin === env.APP_URL && u.pathname === '/preview-route') {
    assert.ok(verifyLookup(env.ROUTE_SECRET, u.searchParams.get('host')!, r.headers.get('x-route-time') ?? undefined, r.headers.get('x-route-sig') ?? undefined));
    return Response.json({ rows });
  }
  seen.push({ url: r.url, headers: r.headers });
  return upstream(r);
}) as typeof fetch;
const req = (host: string, path = '/', headers: Record<string, string> = {}) => new Request(`https://${host}${path}`, { headers });

test('OP #798 worker: no cookie goes to the app, a socket gets 401', async () => {
  const f = fakeFetch(() => new Response('x'));
  const r = await handle(req('t12--op.p.example.com', '/a'), env, { fetch: f });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location')!, /^https:\/\/app\.p\.example\.com\/api\/projects\/3\/preview-open\?task=12/);
  assert.equal((await handle(req('t12--op.p.example.com', '/', { upgrade: 'websocket' }), env, { fetch: f })).status, 401);
  // a cookie for another project is no cookie
  assert.equal((await handle(req('t12--op.p.example.com', '/', { cookie: cookie(9) }), env, { fetch: f })).status, 302);
});

test('OP #798 worker: a signed link becomes the cookie on the whole domain and leaves the address', async () => {
  const tok = signPreviewToken(KEY, { k: 'pv', m: 0, p: 3, u: 1, exp: Date.now() + 60_000 });
  const r = await handle(req('op.p.example.com', `/?op_token=${tok}&task=12`), env, { fetch: fakeFetch(() => new Response('x')) });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), 'https://op.p.example.com/?task=12');
  const c = r.headers.get('set-cookie')!;
  assert.match(c, /^op_preview=.+; Domain=p\.example\.com; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=Lax$/);
  assert.equal((await handle(req('op.p.example.com', '/?op_token=bad'), env, { fetch: fakeFetch(() => new Response('x')) })).status, 403);
});

test('OP #798 worker: a cloud target is fetched, the gate cookie is not forwarded, headers and cookies are rewritten', async () => {
  seen.length = 0;
  const f = fakeFetch(() => {
    const h = new Headers({ Location: 'https://svc-12.a.run.app/login', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'" });
    h.append('Set-Cookie', 'a=1; Path=/; Domain=svc-12.a.run.app');
    h.append('Set-Cookie', 'b=2; Path=/');
    return new Response('hi', { status: 302, headers: h });
  });
  const r = await handle(req('t12--op.p.example.com', '/app?x=1', { cookie: `s=1; ${cookie()}` }), env, { fetch: f });
  assert.equal(seen[0]!.url, 'https://svc-12.a.run.app/app?x=1');
  assert.equal(seen[0]!.headers.get('cookie'), 's=1');
  assert.equal(seen[0]!.headers.get('x-forwarded-host'), 't12--op.p.example.com');
  assert.equal(r.headers.get('location'), 'https://t12--op.p.example.com/login');
  assert.equal(r.headers.get('x-frame-options'), null);
  assert.deepEqual(r.headers.getSetCookie(), ['a=1; Path=/; Domain=t12--op.p.example.com', 'b=2; Path=/']);
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(r.headers.get('content-security-policy')!, /^default-src 'self', frame-ancestors https:\/\/op\.p\.example\.com https:\/\/app\.p\.example\.com$|default-src 'self'/);
  assert.doesNotMatch(r.headers.get('content-security-policy')!, /'none'/);
});

test('OP #798 worker: a machine target is its stable tunnel name with the original host in a header', async () => {
  seen.length = 0;
  await handle(req('t13--op.p.example.com', '/', { cookie: cookie() }), env, { fetch: fakeFetch(() => new Response('ok')) });
  assert.equal(seen[0]!.url, 'https://mac-1.p.example.com/');
  assert.equal(seen[0]!.headers.get('x-forwarded-host'), 't13--op.p.example.com');
});

test('OP #798 worker: a web socket reply is handed through untouched', async () => {
  const ws = Object.assign(new Response(null), { webSocket: {} });
  const r = await handle(req('t12--op.p.example.com', '/hmr', { cookie: cookie(), upgrade: 'websocket' }), env, { fetch: fakeFetch(() => ws) });
  assert.equal(r, ws);
});

test('OP #798 worker: nothing up shows the starting page, unknown hosts 404, the switcher works with no target at all', async () => {
  const f = fakeFetch(() => { throw new Error('no target should be called'); });
  const s = await handle(req('t14--op.p.example.com', '/', { cookie: cookie() }), env, { fetch: f });
  assert.equal(s.status, 503);
  assert.match(await s.text(), /starting/);
  assert.equal((await handle(req('t99--op.p.example.com', '/', { cookie: cookie() }), env, { fetch: f })).status, 404);
  const sw = await handle(req('op.p.example.com', '/', { cookie: cookie() }), env, { fetch: f });
  assert.equal(sw.status, 200);
  assert.match(await sw.text(), /<select id="v">/);
});
