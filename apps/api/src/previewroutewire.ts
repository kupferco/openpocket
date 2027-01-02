// Database and Cloudflare glue for the preview routes (OP #798). The rules are in previewroute.ts.
import { pool } from './db.js';
import { config } from './config.js';
import { PREVIEW_TOKEN_MS, parseHost, signPreviewToken, switcherUrl } from './previewaddress.js';
import { previewSigningKey, providerOfUrl, routeHost, targetHeaders, vercelBypassSecret, workerUsageAlert, cleanOrigin, type RouteProvider, type RouteRow } from './previewroute.js';
import { projectLabel, versionHost } from './previewaddress.js';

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
  return rows.map((r) => ({ host: r.host, projectId: Number(r.project_id), label: r.label, number: Number(r.number), provider: r.provider, machineHost: r.tunnel_hostname, targetUrl: r.target_url, up: r.up, title: r.title, headers: targetHeaders(r.provider, r.provider === 'vercel' ? vercelBypassSecret(config.encryptionKey, Number(r.project_id)) : null) }));
}

// A project whose address has no rows yet: its switcher says "No versions yet" instead of answering 404.
export async function projectOfLabel(hostHeader: string | undefined, domain = config.cloudflare.domain): Promise<{ id: number; label: string } | null> {
  const m = parseHost(hostHeader, domain);
  if (!m || m.kind !== 'switcher') return null;
  const { rows } = await pool.query<{ id: string; code: string | null }>('SELECT id, code FROM projects');
  const codes = rows.map((r) => r.code);
  const hit = rows.find((r) => projectLabel(r.code, Number(r.id), codes) === m.label);
  return hit ? { id: Number(hit.id), label: m.label } : null;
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

// ---- OP #799: the machine and cloud targets ----
async function labelOf(projectId: number): Promise<string | null> {
  const code = (await pool.query<{ code: string | null }>('SELECT code FROM projects WHERE id = $1', [projectId])).rows[0]?.code;
  if (code === undefined) return null;
  const codes = (await pool.query<{ code: string | null }>('SELECT code FROM projects WHERE lower(code) = lower($1)', [code])).rows.map((r) => r.code);
  return projectLabel(code, projectId, codes);
}

// A machine's listed versions are its rows (one per version, `up`); rows of versions it no longer lists are removed. No DNS, no ingress.
export async function syncMachineRoutes(machineId: number, projects: { projectId: number; label: string; versions: { number: number; title?: string }[] }[]): Promise<void> {
  const domain = config.cloudflare.domain;
  if (!domain) return;
  const keep: string[] = [];
  for (const p of projects) for (const v of p.versions) keep.push(await setRoute({ projectId: p.projectId, label: p.label, number: v.number, provider: 'machine', runnerId: machineId, up: true, title: v.title ?? null }, domain));
  await pool.query(`DELETE FROM preview_routes WHERE runner_id = $1 AND provider = 'machine' AND NOT (host = ANY($2::text[]))`, [machineId, keep]);
}

// One version's number: the per-project task number (its address `t<n>--<label>`).
async function taskNumber(taskId: number): Promise<number | null> {
  const r = (await pool.query<{ n: string }>('SELECT COALESCE(project_number, id) AS n FROM tasks WHERE id = $1', [taskId])).rows[0];
  return r ? Number(r.n) : null;
}

// A preview reported by the pipeline (/hooks/preview, a Vercel deployment, ...) fills the version's route target and the task's link
// becomes the fixed address. Returns that address, or null when it does not apply (no preview domain, not a known provider): the
// reported link then stays the task's link, as before. Never throws: a failed write keeps the old behaviour.
export async function routeForReport(task: { id: number; projectId: number }, reportedUrl: string, hook: { vercelBypass?: (projectId: number, secret: string) => Promise<void> } = {}): Promise<string | null> {
  try {
    const domain = config.cloudflare.domain;
    const provider = providerOfUrl(reportedUrl);
    if (!domain || !provider || provider === 'machine') return null;
    const [label, number] = await Promise.all([labelOf(task.projectId), taskNumber(task.id)]);
    if (!label || number === null) return null;
    const host = await setRoute({ projectId: task.projectId, label, number, provider, targetUrl: cleanOrigin(reportedUrl), up: true }, domain);
    if (provider === 'vercel') await hook.vercelBypass?.(task.projectId, vercelBypassSecret(config.encryptionKey, task.projectId)).catch((e: Error) => console.error(`vercel bypass of project ${task.projectId}`, e.message));
    return `https://${host}`;
  } catch (err) { console.error(`preview route of task ${task.id}`, (err as Error).message); return null; }
}

// The preview toggle (OP-725/OP-729): rewrites the route only, a database write, never a deploy. `machine` points the version at its host,
// `cloud` at the cloud service's address (the route keeps its old target while that is not known). The Worker is not touched.
export async function moveRoute(task: { id: number; projectId: number }, to: 'machine' | 'cloud', i: { runnerId?: number | null; cloudUrl?: string | null }): Promise<void> {
  const domain = config.cloudflare.domain;
  if (!domain) return;
  const [label, number] = await Promise.all([labelOf(task.projectId), taskNumber(task.id)]);
  if (!label || number === null) return;
  const host = versionHost(label, number, domain);
  if (to === 'machine') {
    if (i.runnerId) await setRoute({ projectId: task.projectId, label, number, provider: 'machine', runnerId: i.runnerId, targetUrl: null, up: true }, domain);
    return;
  }
  const provider = providerOfUrl(i.cloudUrl);
  if (provider && provider !== 'machine') await setRoute({ projectId: task.projectId, label, number, provider, runnerId: null, targetUrl: cleanOrigin(i.cloudUrl), up: true }, domain);
  else await pool.query('UPDATE preview_routes SET up = FALSE, updated_at = now() WHERE host = $1', [host]); // cloud not up yet: "starting" page, no gap for a stale target
}

// One time, at start: open tasks whose stored link is a reported run.app / vercel.app address get a route and the fixed address as their link.
// The old address keeps answering as long as its service lives (nothing is done to it). Idempotent: a task already on the fixed address is skipped.
export async function rewriteStoredLinks(): Promise<number> {
  const domain = config.cloudflare.domain;
  if (!domain || config.isPreview) return 0;
  const { rows } = await pool.query<{ id: string; project_id: string; preview_url: string }>(
    `SELECT id, project_id, preview_url FROM tasks WHERE preview_url IS NOT NULL AND state NOT IN ('merged','closed') AND archive_override IS DISTINCT FROM 'archived'`);
  let n = 0;
  for (const t of rows) {
    const host = await routeForReport({ id: Number(t.id), projectId: Number(t.project_id) }, t.preview_url);
    if (!host) continue;
    await pool.query('UPDATE tasks SET preview_url = $2 WHERE id = $1', [t.id, host]);
    n++;
  }
  if (n) console.log(`Preview links: ${n} open task(s) moved to their fixed address.`);
  return n;
}

// The fixed address of a task's preview, from names alone (it exists before the service does). Null without the preview domain.
export async function previewAddressOf(projectId: number, taskId: number): Promise<string | null> {
  const domain = config.cloudflare.domain;
  if (!domain) return null;
  const owns = (await pool.query('SELECT 1 FROM tasks WHERE id = $1 AND project_id = $2', [taskId, projectId])).rowCount;
  if (!owns) return null;
  const [label, number] = await Promise.all([labelOf(projectId), taskNumber(taskId)]);
  return label && number !== null ? `https://${versionHost(label, number, domain)}` : null;
}
