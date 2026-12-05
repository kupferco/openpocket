// The fixed address of a served project and the sign-in to it (OP #552, plan #475 phase 3). Pure: names, claims and headers in,
// strings out. One project = one address `<label>.<preview-domain>` (the switcher); each version = its own origin
// `t<number>--<label>.<preview-domain>`. The label is the project code (#438), made unique when two orgs picked the same code.
// The agent proxy routes by hostname and only lets in a browser that holds a cookie it issued after a signed link from here.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { RESERVED_PROJECT_CODES } from './orgrules.js';

export const PREVIEW_TOKEN_MS = 10 * 60_000;
export const PREVIEW_COOKIE_MS = 8 * 3600_000;
export const PREVIEW_COOKIE = 'op_preview';
// Hosts under the preview domain that are not projects: the app itself and the usual service names (see orgrules.ts RESERVED_PROJECT_CODES).
export const RESERVED_LABELS: ReadonlySet<string> = new Set(RESERVED_PROJECT_CODES.map((c) => c.toLowerCase()));

// A DNS label: lowercase letters, digits and single hyphens, 1 to 40 characters, not starting or ending with a hyphen and with
// no double hyphen (that is the separator between version and project).
export function projectLabel(code: string | null | undefined, projectId: number, otherCodes: (string | null)[] = []): string {
  const base = String(code ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
  const clash = otherCodes.filter((c) => String(c ?? '').toLowerCase() === String(code ?? '').toLowerCase()).length > 1;
  // OP #726: a label the app's own address (`app.`) or another service owns is never handed out; the id makes it unique.
  if (!base || RESERVED_LABELS.has(base)) return `${base || 'p'}${base ? '-' : ''}${projectId}`;
  return clash ? `${base}-${projectId}` : base;
}

const domainOf = (d: string): string => d.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
export const fixedHost = (label: string, domain: string): string => `${label}.${domainOf(domain)}`;
// OP #557: a feature's version has a number above FEATURE_NUMBER_BASE (featureversions.ts) and its own prefix: `f<n>--<label>`.
const FEATURE_BASE = 100_000_000;
export const versionHost = (label: string, taskNumber: number, domain: string): string =>
  `${taskNumber > FEATURE_BASE ? `f${taskNumber - FEATURE_BASE}` : `t${taskNumber}`}--${label}.${domainOf(domain)}`;

export type HostMatch = { kind: 'switcher'; label: string } | { kind: 'version'; label: string; number: number };
// Which of the host's addresses a request is for. Unknown or malformed: null (the proxy answers 404).
export function parseHost(hostHeader: string | undefined, domain: string): HostMatch | null {
  const d = domainOf(domain);
  const host = String(hostHeader ?? '').toLowerCase().replace(/:\d+$/, '');
  if (!d || !host.endsWith(`.${d}`)) return null;
  const first = host.slice(0, -(d.length + 1));
  if (!/^[a-z0-9-]{1,60}$/.test(first)) return null;
  const v = /^t(\d{1,9})--([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(first);
  if (v) return { kind: 'version', label: v[2]!, number: Number(v[1]) };
  const f = /^f(\d{1,8})--([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(first);
  if (f) return { kind: 'version', label: f[2]!, number: FEATURE_BASE + Number(f[1]) };
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(first)) return { kind: 'switcher', label: first };
  return null;
}

// What the browser opens: the fixed address with the version and route picked. Same-site paths only (deeplink.ts).
export function switcherUrl(i: { label: string; domain: string; taskNumber?: number | string | null; path?: string | null; token?: string | null }): string {
  const u = new URL(`https://${fixedHost(i.label, i.domain)}/`);
  if (i.token) u.searchParams.set('op_token', i.token);
  if (i.taskNumber) u.searchParams.set('task', String(i.taskNumber));
  const p = safePath(i.path);
  if (p) u.searchParams.set('path', p);
  return u.toString();
}
export const safePath = (p: string | null | undefined): string | null => (p && /^\/(?!\/)[^\s\\]*$/.test(p) ? p : null);

// ---- signed link and cookie (the #513 scheme, bound to project and user) ----
export interface PreviewClaims { k: 'pv'; m: number; p: number; u: number; exp: number }
const b64 = (s: string): string => Buffer.from(s).toString('base64url');
const mac = (key: string, body: string): string => createHmac('sha256', key).update(body).digest('base64url');

export function signPreviewToken(key: string, c: PreviewClaims): string {
  const body = b64(JSON.stringify(c));
  return `${body}.${mac(key, body)}`;
}
export function verifyPreviewToken(key: string, token: string, now = Date.now()): PreviewClaims | null {
  const [body, sig] = String(token ?? '').split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(key, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PreviewClaims;
    return c.k === 'pv' && [c.m, c.p, c.u, c.exp].every((n) => typeof n === 'number') && c.exp > now ? c : null;
  } catch { return null; }
}

// ---- response headers the proxy adds to everything it serves ----
// noindex always; a version may be framed by the switcher and by OpenPocket only (plan "Version isolation").
export function previewHeaders(i: { switcherHost: string; openpocketUrl?: string | null }): Record<string, string> {
  const ancestors = [`https://${i.switcherHost}`, i.openpocketUrl ? new URL(i.openpocketUrl).origin : null].filter(Boolean).join(' ');
  return { 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': `frame-ancestors ${ancestors}`, 'Referrer-Policy': 'no-referrer' };
}

// ---- Cloudflare: the one catch-all ingress of a host's tunnel, and the DNS names that point at it ----
export function ingressFor(domain: string, proxyPort: number): { hostname?: string; service: string }[] {
  return [{ hostname: `*.${domainOf(domain)}`, service: `http://localhost:${proxyPort}` }, { service: 'http_status:404' }];
}
// Every name a served project needs: its fixed address and one per listed version. Deduplicated, sorted.
export function dnsNames(i: { domain: string; projects: { label: string; versions: number[] }[] }): string[] {
  const out = new Set<string>();
  for (const p of i.projects) { out.add(fixedHost(p.label, i.domain)); for (const n of p.versions) out.add(versionHost(p.label, n, i.domain)); }
  return [...out].sort();
}
