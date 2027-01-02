// One preview link, a route table behind it (OP #798, plan #781 steps 1 to 3). Pure: names, rows and headers in, answers out.
// The link of a version is always computed from names (previewaddress.ts): `t<n>--<code>.<domain>` for a task, `f<n>--<code>.<domain>`
// for a feature. Behind it one row per version says where it runs: a machine, or any https origin (Cloud Run, Vercel, ...).
// The Cloudflare Worker (previewworker.ts) is deployed once and only asks for this answer; moving a preview is a database write.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { fixedHost, parseHost, versionHost } from './previewaddress.js';

export const ROUTE_CACHE_SECONDS = 30;
// A hosting provider becomes a route target by being listed here, which is the same list onboarding offers (OP #799). No manual adding of hosts:
// a reported preview address is matched to its provider by `hostPattern`, and `needsBypass` says it gates previews (Vercel deployment protection).
export const PROVIDERS = {
  machine: { hostPattern: null, needsBypass: false },
  cloudrun: { hostPattern: /\.run\.app$/i, needsBypass: false },
  vercel: { hostPattern: /\.vercel\.app$/i, needsBypass: true },
} as const satisfies Record<string, { hostPattern: RegExp | null; needsBypass: boolean }>;
export type RouteProvider = keyof typeof PROVIDERS;
export const ROUTE_PROVIDERS = Object.keys(PROVIDERS) as RouteProvider[];
// Which provider a reported preview address belongs to. Null: not a known provider, the reported link stays as it is.
export function providerOfUrl(url: string | null | undefined): RouteProvider | null {
  const origin = cleanOrigin(url);
  if (!origin) return null;
  const h = new URL(origin).hostname;
  return ROUTE_PROVIDERS.find((p) => PROVIDERS[p].hostPattern?.test(h)) ?? null;
}
// Vercel deployment protection: the Worker sends the project's bypass secret, which OpenPocket derives (never stored) and sets once on the Vercel project.
export const VERCEL_BYPASS_HEADER = 'x-vercel-protection-bypass';
export const vercelBypassSecret = (master: string, projectId: number): string => createHmac('sha256', master).update(`openpocket:vercel-bypass:v1:${projectId}`).digest('hex').slice(0, 32);
export const targetHeaders = (provider: RouteProvider, secret: string | null): Record<string, string> => (PROVIDERS[provider].needsBypass && secret ? { [VERCEL_BYPASS_HEADER]: secret } : {});
export const providerKind = (p: RouteProvider): 'machine' | 'url' => (p === 'machine' ? 'machine' : 'url');

export interface RouteRow {
  host: string; // the version's own address, computed by `routeHost`
  projectId: number;
  label: string;
  number: number; // task project number, or feature number + FEATURE base (previewaddress.ts)
  provider: RouteProvider;
  machineHost: string | null; // machine: the tunnel name the Worker fetches
  targetUrl: string | null; // url: the https origin
  up: boolean;
  title?: string | null;
  headers?: Record<string, string>; // sent to the target (Vercel bypass)
}
export const routeHost = (label: string, number: number, domain: string): string => versionHost(label, number, domain);

export type Target = { kind: 'machine'; host: string } | { kind: 'url'; origin: string };
export type RouteAnswer =
  | { status: 'ok'; host: string; projectId: number; target: Target; headers?: Record<string, string>; label: string; number: number }
  | { status: 'starting'; host: string; projectId: number; label: string; number: number }
  | { status: 'switcher'; host: string; projectId: number; label: string; versions: { host: string; label: string; number: number; title: string; up: boolean }[] }
  | { status: 'unavailable' }
  | { status: 'unknown' };

// An origin the Worker may fetch: https, no credentials, no port tricks, no private or local names. Anything else is not a target.
export function cleanOrigin(u: string | null | undefined): string | null {
  try {
    const x = new URL(String(u ?? ''));
    if (x.protocol !== 'https:' || x.username || x.password) return null;
    const h = x.hostname.toLowerCase();
    if (!h.includes('.') || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.endsWith('.internal') || h.endsWith('.local')) return null;
    return x.origin;
  } catch { return null; }
}

export function targetOf(r: Pick<RouteRow, 'provider' | 'machineHost' | 'targetUrl'>): Target | null {
  if (providerKind(r.provider) === 'machine') return r.machineHost && /^[a-z0-9.-]+$/i.test(r.machineHost) ? { kind: 'machine', host: r.machineHost.toLowerCase() } : null;
  const origin = cleanOrigin(r.targetUrl);
  return origin ? { kind: 'url', origin } : null;
}

// Host to answer. `rows` are the project's route rows (the caller read them by the label in the host).
export function resolveRoute(hostHeader: string | undefined, domain: string, rows: RouteRow[], project: { id: number; label: string } | null = null): RouteAnswer {
  const m = parseHost(hostHeader, domain);
  if (!m) return { status: 'unknown' };
  const mine = rows.filter((r) => r.label === m.label);
  if (m.kind === 'switcher') {
    // A known project with no versions is still a page ("No versions yet"), never a 404.
    if (!mine.length) return project && project.label === m.label ? { status: 'switcher', host: fixedHost(m.label, domain), projectId: project.id, label: m.label, versions: [] } : { status: 'unknown' };
    const versions = mine.map((r) => ({ host: r.host, label: r.label, number: r.number, title: r.title?.trim() || versionName(r.number), up: r.up && !!targetOf(r) })).sort((a, b) => b.number - a.number);
    return { status: 'switcher', host: fixedHost(m.label, domain), projectId: mine[0]!.projectId, label: m.label, versions };
  }
  const row = mine.find((r) => r.number === m.number);
  if (!row) return { status: 'unknown' };
  const target = row.up ? targetOf(row) : null;
  return target ? { status: 'ok', host: row.host, projectId: row.projectId, target, ...(row.headers && Object.keys(row.headers).length ? { headers: row.headers } : {}), label: m.label, number: m.number } : { status: 'starting', host: row.host, projectId: row.projectId, label: m.label, number: m.number };
}
const FEATURE_BASE = 100_000_000;
export const versionName = (n: number): string => (n > FEATURE_BASE ? `Feature ${n - FEATURE_BASE}` : `Task ${n}`);

// ---- keys and the signed lookup ----
// One derived key for the preview token and the op_preview cookie, so the Worker never holds the master key; and one for the lookup.
export const previewSigningKey = (master: string): string => createHmac('sha256', master).update('openpocket:preview-token:v1').digest('base64url');
export const routeSecret = (master: string): string => createHmac('sha256', master).update('openpocket:preview-route:v1').digest('base64url');
const sig = (secret: string, host: string, ts: string): string => createHmac('sha256', secret).update(`${host}\n${ts}`).digest('base64url');
export const signLookup = (secret: string, host: string, now = Date.now()): { ts: string; sig: string } => ({ ts: String(now), sig: sig(secret, host, String(now)) });
export function verifyLookup(secret: string, host: string, ts: string | undefined, got: string | undefined, now = Date.now()): boolean {
  if (!secret || !ts || !got || !/^\d{10,16}$/.test(ts) || Math.abs(now - Number(ts)) > 5 * 60_000) return false;
  const a = Buffer.from(sig(secret, host, ts));
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- what the Worker does to a response ----
// A Location that points at the target goes back to the version's own host.
export function rewriteLocation(loc: string | null, target: Target, host: string): string | null {
  if (!loc) return loc;
  const t = target.kind === 'url' ? new URL(target.origin).host : target.host;
  try {
    const u = new URL(loc);
    if (u.host.toLowerCase() === t.toLowerCase()) { u.protocol = 'https:'; u.host = host; return u.toString(); }
  } catch { /* relative: stays relative */ }
  return loc;
}
// A cookie that names a Domain gets the version's host (a Domain of the target would be refused by the browser).
export function rewriteSetCookie(cookie: string, host: string): string {
  return cookie.replace(/;\s*Domain=[^;]*/i, `; Domain=${host}`);
}
export const isGateCookie = (name: string): boolean => name === 'op_preview';
// The request's cookies without the gate cookie: the app never sees it.
export function stripGateCookie(cookie: string | null): string | null {
  if (!cookie) return cookie;
  const kept = cookie.split(/;\s*/).filter((c) => c && !isGateCookie(c.split('=')[0]!.trim()));
  return kept.length ? kept.join('; ') : null;
}

// ---- pages ----
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const shell = (title: string, body: string, head = ''): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>${head}<style>body{font:16px system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f6f6f4;color:#1a1a1a}@media(prefers-color-scheme:dark){body{background:#161616;color:#eee}}main{max-width:28rem;padding:2rem;text-align:center}</style></head><body>${body}</body></html>`;
// Shown when no target is up: retries by itself.
export const startingPage = (label: string, number: number): string =>
  shell('Starting', `<main><h1>${esc(versionName(number))} is not running yet</h1><p>The preview of ${esc(label)} is starting, or the machine that runs it is offline. Starting usually takes about 40 seconds. This page tries again by itself, and the link stays the same.</p></main>`, '<meta http-equiv="refresh" content="5">');
export const unavailablePage = (): string => shell('Unavailable', '<main><h1>Temporarily unavailable</h1><p>OpenPocket could not look this address up. This page tries again by itself.</p></main>', '<meta http-equiv="refresh" content="10">');
export const notFoundPage = (): string => shell('Not found', '<main><h1>No preview here</h1><p>This address is not a preview of anything.</p></main>');
// The version switcher for every project: built from the route table, needs no machine and no cloud service.
export function switcherPage(a: Extract<RouteAnswer, { status: 'switcher' }>, picked: { task?: string | null; path?: string | null } = {}): string {
  const ref = /(F?)(\d+)$/i.exec(picked.task ?? ''); // 644, OP-644 or OP-F31
  const want = ref ? a.versions.find((v) => v.host.startsWith(`${ref[1] ? 'f' : 't'}${ref[2]}--`)) : undefined;
  const cur = want ?? a.versions.find((v) => v.up) ?? a.versions[0];
  const path = picked.path && /^\/(?!\/)[^\s\\]*$/.test(picked.path) ? picked.path : '/';
  const opts = a.versions.map((v) => `<option value="${esc(v.host)}"${v === cur ? ' selected' : ''}>${esc(v.title)}${v.up ? '' : ' (starting)'}</option>`).join('');
  const body = `<style>html,body{margin:0;height:100%}body{display:flex;flex-direction:column;place-items:stretch;min-height:0}header{padding:.5rem 1rem;display:flex;gap:.5rem;align-items:center}iframe{flex:1;border:0;width:100%}</style>
<header><label for="v">Version</label><select id="v">${opts}</select></header>
${cur ? `<iframe id="f" src="https://${esc(cur.host)}${esc(path)}" title="Preview"></iframe>` : '<main><p>No versions yet.</p></main>'}
<script>document.getElementById('v').addEventListener('change',function(e){document.getElementById('f').src='https://'+e.target.value+${JSON.stringify(path)}})</script>`;
  return shell(`${a.label} previews`, body);
}

// ---- headers every preview response gets ----
export const gateRedirect = (appUrl: string, projectId: number, host: string, path: string): string => {
  // No cookie: the app signs the person in and sends them back to the switcher with a 10-minute token (preview-open).
  const u = new URL(`/api/projects/${projectId}/preview-open`, appUrl);
  const m = /^([tf])(\d+)--/.exec(host);
  if (m) u.searchParams.set('task', m[1] === 'f' ? `F${m[2]}` : m[2]!);
  if (path && path !== '/') u.searchParams.set('path', path);
  return u.toString();
};

// ---- the Workers free plan (plan #781 Q3): an alert at 60 percent of the daily cap, never a purchase ----
export const WORKER_DAILY_CAP = 100_000;
export const WORKER_ALERT_AT = 0.6;
export function workerUsageAlert(requestsToday: number, cap = WORKER_DAILY_CAP, at = WORKER_ALERT_AT): string | null {
  if (!(requestsToday >= cap * at)) return null;
  const pct = Math.round((requestsToday / cap) * 100);
  return `Preview Worker: ${requestsToday.toLocaleString('en')} requests today, ${pct}% of the free plan's ${cap.toLocaleString('en')} a day. Past the cap requests fail. Switch the Workers plan to paid (about 5 dollars a month) when you want to.`;
}

// The app's own Content-Security-Policy keeps everything but frame-ancestors: ours decides who may frame a preview.
export const stripFrameAncestors = (csp: string | null): string | null => {
  if (!csp) return csp;
  const kept = csp.split(';').map((d) => d.trim()).filter((d) => d && !/^frame-ancestors\b/i.test(d));
  return kept.length ? kept.join('; ') : null;
};
