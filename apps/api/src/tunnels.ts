// Stable Cloudflare Tunnel hostname per machine (OP #513). OpenPocket creates the tunnel and the DNS record through the
// Cloudflare API and hands the agent only the tunnel's run token, so the owner never touches Cloudflare. The agent's own
// proxy checks the signed link (livepreview.ts); the tunnel only forwards to it. Not configured: the agent uses a quick tunnel.
import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';

export const PROXY_PORT = 47821;
const API = 'https://api.cloudflare.com/client/v4';

export const tunnelsConfigured = (): boolean => !!(config.cloudflare.apiToken && config.cloudflare.accountId && config.cloudflare.zoneId && config.cloudflare.domain);

type Fetch = typeof fetch;
async function cf<T>(f: Fetch, method: string, path: string, body?: unknown): Promise<T> {
  const res = await f(`${API}${path}`, { method, headers: { Authorization: `Bearer ${config.cloudflare.apiToken}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = (await res.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: { message: string }[] };
  if (!res.ok || j.success === false) throw new Error(`Cloudflare ${method} ${path}: ${j.errors?.[0]?.message ?? res.status}`);
  return j.result as T;
}

export interface TunnelGrant { mode: 'named'; hostname: string; token: string }

// Creates the tunnel, its route to the agent's proxy and the DNS record once per machine; every later call only reads the token.
export async function ensureTunnel(machineId: number, f: Fetch = fetch): Promise<TunnelGrant | null> {
  if (!tunnelsConfigured()) return null;
  const { accountId, zoneId, domain } = config.cloudflare;
  const cur = (await pool.query<{ tunnel_id: string | null; tunnel_hostname: string | null }>('SELECT tunnel_id, tunnel_hostname FROM runners WHERE id = $1', [machineId])).rows[0];
  if (!cur) return null;
  let id = cur.tunnel_id;
  let hostname = cur.tunnel_hostname;
  if (!id || !hostname) {
    hostname = `m${machineId}-${randomBytes(3).toString('hex')}.${domain}`;
    const t = await cf<{ id: string }>(f, 'POST', `/accounts/${accountId}/cfd_tunnel`, { name: `openpocket-machine-${machineId}-${Date.now().toString(36)}`, config_src: 'cloudflare' });
    id = t.id;
    await cf(f, 'PUT', `/accounts/${accountId}/cfd_tunnel/${id}/configurations`, { config: { ingress: [{ hostname, service: `http://localhost:${PROXY_PORT}` }, { service: 'http_status:404' }] } });
    await cf(f, 'POST', `/zones/${zoneId}/dns_records`, { type: 'CNAME', name: hostname, content: `${id}.cfargotunnel.com`, proxied: true });
    await pool.query('UPDATE runners SET tunnel_id = $2, tunnel_hostname = $3 WHERE id = $1', [machineId, id, hostname]);
  }
  const token = await cf<string>(f, 'GET', `/accounts/${accountId}/cfd_tunnel/${id}/token`);
  return { mode: 'named', hostname, token };
}

// ---- the preview host's stable internal name (OP #799, plan #781 step 4) ----
// A machine is reached by the preview Worker through its one stable tunnel name (`m<id>-...`, made in ensureTunnel). There is no DNS record
// and no tunnel ingress per address any more: the addresses are one wildcard to the Worker, and a route row says which machine serves a version.
// Tunnels that still carry the older wildcard ingress are put back to the single-name rule once. Idempotent.
export async function ensureMachineIngress(machineId: number, f: Fetch = fetch): Promise<boolean> {
  if (!tunnelsConfigured()) return false;
  const { accountId } = config.cloudflare;
  const cur = (await pool.query<{ tunnel_id: string | null; tunnel_hostname: string | null; preview_ingress: boolean }>('SELECT tunnel_id, tunnel_hostname, preview_ingress FROM runners WHERE id = $1', [machineId])).rows[0];
  if (!cur?.tunnel_id || !cur.tunnel_hostname) return false;
  if (cur.preview_ingress) {
    await cf(f, 'PUT', `/accounts/${accountId}/cfd_tunnel/${cur.tunnel_id}/configurations`, { config: { ingress: [{ hostname: cur.tunnel_hostname, service: `http://localhost:${PROXY_PORT}` }, { service: 'http_status:404' }] } });
    await pool.query('UPDATE runners SET preview_ingress = FALSE WHERE id = $1', [machineId]);
  }
  return true;
}
