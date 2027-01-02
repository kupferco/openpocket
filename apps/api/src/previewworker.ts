// The one Cloudflare Worker on the preview wildcard (OP #798, plan #781 step 3). Deployed ONCE: it never knows where a preview goes. For each
// request it asks the app (`GET /preview-route?host=`, signed, cached 30 s), checks the op_preview cookie, adds the safety headers and
// routes. Every rule it uses is in previewroute.ts / previewaddress.ts. Entry for wrangler: `workers/preview/wrangler.toml`.
import { GATE_HEADER, GATE_HEADER_MS, PREVIEW_COOKIE, PREVIEW_COOKIE_MS, previewGateKey, previewHeaders, signPreviewToken, verifyPreviewToken, fixedHost } from './previewaddress.js';
import { ROUTE_CACHE_SECONDS, gateRedirect, notFoundPage, resolveRoute, rewriteLocation, rewriteSetCookie, signLookup, startingPage, stripFrameAncestors, unavailablePage, stripGateCookie, switcherPage, type RouteAnswer, type RouteRow } from './previewroute.js';

export interface WorkerEnv { APP_URL: string; DOMAIN: string; ROUTE_SECRET: string; SIGNING_KEY: string }
export interface WorkerDeps { fetch: typeof fetch; now?: () => number }

// What /preview-route sends back: the rows of the host's project; the rules above turn them into an answer.
export interface RouteReply { rows: RouteRow[]; project?: { id: number; label: string } | null }

export async function lookup(host: string, env: WorkerEnv, deps: WorkerDeps): Promise<RouteAnswer> {
  const s = signLookup(env.ROUTE_SECRET, host, deps.now?.());
  const r = await deps.fetch(`${env.APP_URL}/preview-route?host=${encodeURIComponent(host)}`, { headers: { 'X-Route-Time': s.ts, 'X-Route-Sig': s.sig } });
  if (!r.ok) return { status: 'unavailable' }; // a wrong secret or an app error is not "not a preview"
  const j = (await r.json()) as RouteReply;
  return resolveRoute(host, env.DOMAIN, j.rows ?? [], j.project ?? null);
}

const cookieOf = (req: Request, name: string): string | null => {
  for (const c of (req.headers.get('cookie') ?? '').split(/;\s*/)) { const i = c.indexOf('='); if (i > 0 && c.slice(0, i) === name) return c.slice(i + 1); }
  return null;
};
const page = (html: string, status: number, extra: Record<string, string> = {}): Response => new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store', ...extra } });

export async function handle(req: Request, env: WorkerEnv, deps: WorkerDeps): Promise<Response> {
  const url = new URL(req.url);
  const host = url.host.toLowerCase();
  const now = deps.now?.() ?? Date.now();

  // A signed link from the app: swap the 10-minute token for the 8-hour cookie on the whole domain, then drop it from the address.
  const tok = url.searchParams.get('op_token');
  if (tok) {
    const c = verifyPreviewToken(env.SIGNING_KEY, tok, now);
    if (!c) return page(notFoundPage(), 403);
    url.searchParams.delete('op_token');
    const cookie = signPreviewToken(env.SIGNING_KEY, { ...c, exp: now + PREVIEW_COOKIE_MS });
    return new Response(null, { status: 302, headers: { Location: url.toString(), 'Set-Cookie': `${PREVIEW_COOKIE}=${cookie}; Domain=${env.DOMAIN}; Path=/; Max-Age=${PREVIEW_COOKIE_MS / 1000}; Secure; HttpOnly; SameSite=Lax`, 'Cache-Control': 'no-store' } });
  }

  let a: RouteAnswer;
  try { a = await lookup(host, env, deps); } catch { a = { status: 'unavailable' }; }
  if (a.status === 'unavailable') return page(unavailablePage(), 503, { 'Retry-After': '10' });
  if (a.status === 'unknown') return page(notFoundPage(), 404);

  // The gate: no valid cookie for this project goes to the app to sign in; a socket gets 401 (no redirect can follow).
  const claims = verifyPreviewToken(env.SIGNING_KEY, cookieOf(req, PREVIEW_COOKIE) ?? '', now);
  if (!claims || claims.p !== a.projectId) {
    if (req.headers.get('upgrade')) return new Response('Sign in to see this preview.', { status: 401 });
    return new Response(null, { status: 302, headers: { Location: gateRedirect(env.APP_URL, a.projectId, host, url.pathname + url.search), 'Cache-Control': 'no-store' } });
  }

  const safety = previewHeaders({ switcherHost: fixedHost(a.label, env.DOMAIN), openpocketUrl: env.APP_URL });
  if (a.status === 'switcher') return page(switcherPage(a, { task: url.searchParams.get('task'), path: url.searchParams.get('path') }), 200, safety);
  if (a.status === 'starting') return page(startingPage(a.label, a.number), 503, { ...safety, 'Retry-After': '5' });

  const upstream = new URL(a.target.kind === 'url' ? a.target.origin : `https://${a.target.host}`);
  upstream.pathname = url.pathname;
  upstream.search = url.search;
  const headers = new Headers(req.headers);
  const ck = stripGateCookie(headers.get('cookie'));
  if (ck) headers.set('cookie', ck); else headers.delete('cookie');
  headers.delete(GATE_HEADER); // never trust one from outside
  if (a.target.kind === 'machine') headers.set(GATE_HEADER, signPreviewToken(previewGateKey(env.SIGNING_KEY), { ...claims, exp: now + GATE_HEADER_MS }));
  headers.set('X-Forwarded-Host', host); // a machine's proxy routes by this; a Cloud Run or Vercel origin ignores it
  headers.set('X-Forwarded-Proto', 'https');
  for (const [k, v] of Object.entries(a.headers ?? {})) headers.set(k, v); // the target's own gate (Vercel deployment protection bypass)
  const r = await deps.fetch(new Request(upstream.toString(), { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body, redirect: 'manual' }));
  if ((r as Response & { webSocket?: unknown }).webSocket) return r; // hot-reload socket: handed through untouched

  const out = new Response(r.body, r);
  const cookies = out.headers.getSetCookie();
  out.headers.delete('Set-Cookie');
  for (const c of cookies) out.headers.append('Set-Cookie', rewriteSetCookie(c, host));
  const loc = rewriteLocation(out.headers.get('Location'), a.target, host);
  if (loc) out.headers.set('Location', loc);
  out.headers.delete('X-Frame-Options');
  const csp = stripFrameAncestors(out.headers.get('Content-Security-Policy'));
  if (csp) out.headers.set('Content-Security-Policy', csp); else out.headers.delete('Content-Security-Policy');
  for (const [k, v] of Object.entries(safety)) k === 'Content-Security-Policy' ? out.headers.append(k, v) : out.headers.set(k, v);
  return out;
}

export default { fetch: (req: Request, env: WorkerEnv): Promise<Response> => handle(req, env, { fetch }) };
export { ROUTE_CACHE_SECONDS };
