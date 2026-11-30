// Live preview of a task running on one of the owner's machines (OP #513). The agent keeps the task's dev server in
// the worktree and exposes it through a Cloudflare Tunnel; OpenPocket only shows the button while the tunnel is up and
// hands out a short-lived signed link, so only signed-in OpenPocket users can open it. The agent's proxy checks the
// signature (key = sha256 of the machine credential, which the server stores as credential_hash) and then sets a cookie.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { MachineStatus } from './placement.js';

export const LIVE_TOKEN_MS = 10 * 60_000;

export interface LiveClaims { m: number; t: number; exp: number }

const b64 = (s: string): string => Buffer.from(s).toString('base64url');
const mac = (key: string, body: string): string => createHmac('sha256', key).update(body).digest('base64url');

export function signLiveToken(key: string, claims: LiveClaims): string {
  const body = b64(JSON.stringify(claims));
  return `${body}.${mac(key, body)}`;
}

export function verifyLiveToken(key: string, token: string, now = Date.now()): LiveClaims | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(key, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LiveClaims;
    return typeof c.m === 'number' && typeof c.t === 'number' && typeof c.exp === 'number' && c.exp > now ? c : null;
  } catch { return null; }
}

// What the agent reports in its heartbeat load: { tunnel: {state, hostname, mode, reason}, previews: {"<taskId>": {state, reason}} }.
export type TunnelState = 'off' | 'starting' | 'up' | 'down';
export interface TunnelReport { state: TunnelState; hostname: string | null; mode: 'named' | 'quick' | null; reason: string | null }

export function tunnelOf(load: Record<string, unknown> | null): TunnelReport | null {
  const t = load?.tunnel as Partial<TunnelReport> | undefined;
  if (!t || typeof t !== 'object') return null;
  const state = (['off', 'starting', 'up', 'down'] as const).find((s) => s === t.state) ?? 'down';
  return { state, hostname: typeof t.hostname === 'string' ? t.hostname : null, mode: t.mode === 'named' || t.mode === 'quick' ? t.mode : null, reason: typeof t.reason === 'string' ? t.reason.slice(0, 200) : null };
}

export interface LivePreview {
  // false: the task did not run on a machine, so there is no button at all.
  available: boolean;
  state: 'up' | 'down';
  // Why the button is disabled; null while up.
  reason: string | null;
  url: string | null;
}
export const NO_LIVE: LivePreview = { available: false, state: 'down', reason: null, url: null };

export interface LiveInput {
  taskId: number;
  machineId: number;
  allowApp: boolean;
  status: MachineStatus;
  load: Record<string, unknown> | null;
  key: string | null;
  now?: number;
}

// Pure: is the live preview of this task reachable right now, and if not, why not.
export function livePreview(i: LiveInput): LivePreview {
  const now = i.now ?? Date.now();
  const down = (reason: string): LivePreview => ({ available: true, state: 'down', reason, url: null });
  if (!i.allowApp) return down('Running the app on this machine is switched off on the Machines page.');
  if (i.status === 'offline' || i.status === 'asleep' || i.status === 'disabled') return down(i.status === 'disabled' ? 'This machine is switched off.' : 'This machine is asleep or offline.');
  const tunnel = tunnelOf(i.load);
  if (!tunnel || tunnel.state === 'off') return down(tunnel?.reason ?? 'The tunnel is not running on this machine.');
  if (tunnel.state === 'starting') return down('The tunnel is starting, try again in a minute.');
  if (tunnel.state === 'down' || !tunnel.hostname) return down(tunnel.reason ?? 'The tunnel is down.');
  const previews = (i.load?.previews ?? {}) as Record<string, { state?: string; reason?: string }>;
  const p = previews[String(i.taskId)];
  if (!p) return down('The app is not running for this task on the machine.');
  if (p.state !== 'up') return down(typeof p.reason === 'string' ? p.reason.slice(0, 200) : 'The app is starting on the machine.');
  if (!i.key) return down('The machine has no credential.');
  const token = signLiveToken(i.key, { m: i.machineId, t: i.taskId, exp: now + LIVE_TOKEN_MS });
  return { available: true, state: 'up', reason: null, url: `https://${tunnel.hostname}/?op_token=${encodeURIComponent(token)}` };
}

