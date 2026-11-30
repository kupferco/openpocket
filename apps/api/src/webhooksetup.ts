// Per-repo GitHub webhook (OP #612). OpenPocket receives GitHub events through a webhook on each project's repo, not through
// the GitHub App, so onboarding creates and verifies it. Pure planning here; GitHub calls in github.ts, wiring in contractwire.ts.
import { createHmac } from 'node:crypto';
import { REQUIRED_HOOK_EVENTS, type HookState } from './contract.js';

export interface GhHook { id: number; active: boolean; events: string[]; config: { url?: string } }

/** The per-project secret: derived from the server key and the repo, never stored (like the preview test password). */
export const hookSecret = (key: string, repo: { owner: string; name: string }): string =>
  createHmac('sha256', key).update(`webhook:${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`).digest('base64url');

export const hookUrl = (publicUrl: string): string => `${publicUrl.replace(/\/$/, '')}/hooks/github`;

export type HookPlan = { action: 'create' } | { action: 'update'; id: number; why: string } | { action: 'ok'; id: number };

export function planWebhook(hooks: GhHook[], url: string): HookPlan {
  const mine = hooks.filter((h) => h.config?.url === url).sort((a, b) => a.id - b.id);
  const h = mine[0];
  if (!h) return { action: 'create' };
  const missing = REQUIRED_HOOK_EVENTS.filter((e) => !h.events.includes(e));
  if (!h.active) return { action: 'update', id: h.id, why: 'it was switched off' };
  if (missing.length) return { action: 'update', id: h.id, why: `it lacked ${missing.join(', ')}` };
  // The secret cannot be read back; an update always sets it again, so `ok` only when nothing else is wrong.
  return { action: 'ok', id: h.id };
}

export function hookState(hooks: GhHook[], url: string, lastDelivery: { status: string; code: number } | null): HookState {
  const h = hooks.filter((x) => x.config?.url === url)[0];
  if (!h) return { exists: false, active: false, events: [], lastDelivery: null, lastDeliveryOk: null };
  return {
    exists: true, active: h.active, events: h.events,
    lastDelivery: lastDelivery ? (lastDelivery.status || String(lastDelivery.code)) : null,
    lastDeliveryOk: lastDelivery ? lastDelivery.code >= 200 && lastDelivery.code < 300 : null,
  };
}
