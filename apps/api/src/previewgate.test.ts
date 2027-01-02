// OP #820: the Worker and the machine agree on one gate. Each side was tested alone before and both passed while together they answered 401.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, type WorkerEnv } from './previewworker.js';
import { previewGateKey, signPreviewToken } from './previewaddress.js';
import { previewSigningKey, routeHost, routeSecret, type RouteRow } from './previewroute.js';
// @ts-expect-error plain JS module
import { Agent, PreviewSlots } from '../../agent/openpocket-agent.mjs';

const D = 'p.example.com';
const KEY = previewSigningKey('master');
const env: WorkerEnv = { APP_URL: 'https://app.p.example.com', DOMAIN: D, ROUTE_SECRET: routeSecret('master'), SIGNING_KEY: KEY };
const row: RouteRow = { host: routeHost('op', 12, D), projectId: 3, label: 'op', number: 12, provider: 'machine', machineHost: 'tun.example.com', targetUrl: null, up: true, title: 'A' };

test('a warm machine version answers through the Worker and the agent, and a direct hit without the Worker header is refused', async () => {
  const slots = new PreviewSlots({});
  slots.routes = { domain: D, gateKey: previewGateKey(KEY), projects: [{ projectId: 3, label: 'op', repo: 'o/op', versions: [{ taskId: 1, number: 12, title: 'A' }] }] };
  slots.slots.set(1, { state: 'starting', port: 1, projectId: 3, number: 12 }); // not warm: the agent answers 503 only when the sign-in passed
  const agent: Record<string, unknown> = { cfg: { url: 'https://op.example' }, slots, opens: [] };
  for (const m of ['previewTarget', 'previewUser', 'findVersion', 'logOpen', 'previewRequest']) agent[m] = Agent.prototype[m];
  const ask = (headers: Record<string, string>) => {
    const out = { status: 0 };
    (agent.previewRequest as (q: unknown, r: unknown) => boolean)({ headers, url: '/', method: 'GET' }, { writeHead: (s: number) => { out.status = s; }, end: () => undefined, headersSent: false });
    return out.status;
  };
  const cookie = `op_preview=${signPreviewToken(KEY, { k: 'pv', m: 0, p: 3, u: 1, exp: Date.now() + 60_000 })}`;
  let reached = 0;
  const f = (async (r: Request | string) => {
    if (typeof r === 'string' || String(r instanceof Request ? r.url : r).includes('/preview-route')) return new Response(JSON.stringify({ rows: [row] }));
    const h: Record<string, string> = {};
    (r as Request).headers.forEach((v, k) => { h[k] = v; });
    reached = ask(h);
    return new Response('ok');
  }) as typeof fetch;
  await handle(new Request(`https://${row.host}/`, { headers: { cookie } }), env, { fetch: f });
  assert.equal(reached, 503, 'the agent accepted the Worker\'s header (503 = past the gate, version not warm)');
  assert.equal(ask({ host: 'tun.example.com', 'x-forwarded-host': row.host }), 401, 'no header, no entry');
  assert.equal(ask({ host: 'tun.example.com', 'x-forwarded-host': row.host, 'x-op-gate': signPreviewToken('x'.repeat(40), { k: 'pv', m: 0, p: 3, u: 1, exp: Date.now() + 60_000 }) }), 401, 'a header signed with another key');
});

test('a failed lookup is 503, and a known project with no versions is a page', async () => {
  const bad = (async () => new Response('no', { status: 401 })) as typeof fetch;
  const cookie = `op_preview=${signPreviewToken(KEY, { k: 'pv', m: 0, p: 3, u: 1, exp: Date.now() + 60_000 })}`;
  assert.equal((await handle(new Request(`https://op.${D}/`, { headers: { cookie } }), env, { fetch: bad })).status, 503);
  const empty = (async () => new Response(JSON.stringify({ rows: [], project: { id: 3, label: 'op' } }))) as typeof fetch;
  const r = await handle(new Request(`https://op.${D}/`, { headers: { cookie } }), env, { fetch: empty });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /No versions yet/);
});
