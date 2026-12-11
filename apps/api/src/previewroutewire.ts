// Database and Cloudflare glue for the preview routes (OP #798). The rules are in previewroute.ts.
import { pool } from './db.js';
import { config } from './config.js';
import { PREVIEW_TOKEN_MS, parseHost, signPreviewToken, switcherUrl } from './previewaddress.js';
import { previewSigningKey, routeHost, workerUsageAlert, type RouteProvider, type RouteRow } from './previewroute.js';

// Write (or move) one version's route. The host is computed from names; callers never pass an address.
export async function setRoute(i: { projectId: number; label: string; number: number; provider: RouteProvider; runnerId?: number | null; targetUrl?: string | null; up: boolean; title?: string | null }, domain = config.cloudflare.domain): Promise<string> {
  const host = routeHost(i.label, i.number, domain);
  await pool.query(
    `INSERT INTO preview_routes (host, project_id, label, number, provider, runner_id, target_url, up, title)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (host) DO UPDATE SET project_id = $2, provider = $5, runner_id = $6, target_url = $7, up = $8, title = COALESCE($9, preview_routes.title), updated_at = now()`,
    [host, i.projectId, i.label, i.number, i.provider, i.runnerId ?? null, i.targetUrl ?? null, i.up, i.title ?? null]);
  return host;
}
export async function removeRoute(host: string): Promise<void> { await pool.query('DELETE FROM preview_routes WHERE host = $1', [host]); }

// The rows for the project that owns the host's label.
export async function routeRows(hostHeader: string | undefined, domain = config.cloudflare.domain): Promise<RouteRow[]> {
  const m = parseHost(hostHeader, domain);
  if (!m) return [];
  const { rows } = await pool.query<{ host: string; project_id: string; label: string; number: string; provider: RouteProvider; target_url: string | null; up: boolean; title: string | null; tunnel_hostname: string | null }>(
    `SELECT r.host, r.project_id, r.label, r.number, r.provider, r.target_url, r.up, r.title, m.tunnel_hostname
       FROM preview_routes r LEFT JOIN runners m ON m.id = r.runner_id WHERE r.label = $1 ORDER BY r.number`, [m.label]);
  return rows.map((r) => ({ host: r.host, projectId: Number(r.project_id), label: r.label, number: Number(r.number), provider: r.provider, machineHost: r.tunnel_hostname, targetUrl: r.target_url, up: r.up, title: r.title }));
}

// Requests the preview Worker served today, from Cloudflare's analytics (GraphQL). Null without the settings or when the read fails.
export async function workerRequestsToday(f: typeof fetch = fetch, now = new Date()): Promise<number | null> {
  const c = config.cloudflare;
  if (!c.apiToken || !c.accountId) return null;
  const day = now.toISOString().slice(0, 10);
  const query = `query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:1000,filter:{date:$d}){sum{requests}}}}}`;
  try {
    const r = await f('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: `Bearer ${c.apiToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { a: c.accountId, d: day } }) });
    if (!r.ok) return null;
    const j = (await r.json()) as { data?: { viewer?: { accounts?: { workersInvocationsAdaptive?: { sum?: { requests?: number } }[] }[] } } };
    const list = j.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive;
    return list ? list.reduce((n, x) => n + (x.sum?.requests ?? 0), 0) : null;
  } catch { return null; }
}

// Sweep step: one alert a day at 60 percent of the cap (an alert, never a purchase). Posts to ALERT_WEBHOOK_URL like the health alert.
let alertedDay = '';
export async function checkWorkerUsage(post: typeof fetch = fetch, now = new Date()): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  if (alertedDay === day) return;
  const n = await workerRequestsToday(post, now);
  const text = n === null ? null : workerUsageAlert(n);
  if (!text) return;
  alertedDay = day;
  console.warn(text);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (url) await post(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }).catch(() => undefined);
}

// The signed link for a project that has routes: the Worker verifies it with the derived key and sets the cookie. Null: no routes.
export async function routedOpenLink(projectId: number, userId: number, i: { task?: number | string | null; path?: string | null }, now = Date.now(), domain = config.cloudflare.domain): Promise<{ url: string } | null> {
  const r = (await pool.query<{ label: string }>('SELECT label FROM preview_routes WHERE project_id = $1 LIMIT 1', [projectId])).rows[0];
  if (!r) return null;
  const token = signPreviewToken(previewSigningKey(config.encryptionKey), { k: 'pv', m: 0, p: projectId, u: userId, exp: now + PREVIEW_TOKEN_MS });
  return { url: switcherUrl({ label: r.label, domain, taskNumber: i.task ?? null, path: i.path ?? null, token }) };
}
