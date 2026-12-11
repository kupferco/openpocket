// OP #787: the Profile screen's Claude API key (hosted mode). It sits on the existing per-user mechanism (`apikey.ts`): the key is checked once,
// written to the user's repos as the Actions secret ANTHROPIC_API_KEY, and only its last four characters are kept (`user_settings.api_key_last4`).
// No new storage. The key is never logged, never in a URL and never sent back.
import type { Request, Response, Router } from 'express';
import { config } from '../config.js';
import { pool } from '../db.js';
import { ApiKeyError, removeApiKey, saveApiKey, type ApiKeyDeps } from '../apikey.js';
import { keyDeps } from '../enginewire.js';

export interface ProfileKeyView { available: boolean; set: boolean; last4: string | null }

export interface ProfileKeyDeps {
  userId(req: Request): number | null;
  multi(): boolean;
  keys(): ApiKeyDeps | null;
  last4(userId: number): Promise<string | null>;
  save?: typeof saveApiKey;
  remove?: typeof removeApiKey;
}

const real = (userId: (req: Request) => number | null): ProfileKeyDeps => ({
  userId,
  multi: () => config.mode === 'multi',
  keys: keyDeps,
  last4: async (userId) => (await pool.query<{ api_key_last4: string | null }>('SELECT api_key_last4 FROM user_settings WHERE user_id = $1', [userId])).rows[0]?.api_key_last4 ?? null,
});

/** The Profile view: only the mode check, whether a key is set and its last four. Never the key. */
export async function viewFor(d: ProfileKeyDeps, userId: number): Promise<ProfileKeyView> {
  if (!d.multi() || !d.keys()) return { available: false, set: false, last4: null };
  const last4 = await d.last4(userId);
  return { available: true, set: last4 !== null, last4 };
}

export function profileKeyRoutes(router: Router, getUserId: (req: Request) => number | null, deps?: ProfileKeyDeps): void {
  const d = deps ?? real(getUserId);
  const gate = (req: Request, res: Response): number | null => {
    const id = d.userId(req);
    if (id === null) res.status(401).json({ error: 'Sign in first' });
    return id;
  };
  const fail = (res: Response, err: unknown) => {
    // Only our own plain messages are shown; the pasted key is never echoed.
    if (!(err instanceof ApiKeyError)) console.error('profile key change failed', err instanceof Error ? err.name : 'error');
    res.status(err instanceof ApiKeyError ? err.status : 500).json({ error: err instanceof ApiKeyError ? err.message : 'Something went wrong. Nothing was changed.' });
  };
  router.get('/profile/coding-key', async (req, res) => {
    const id = gate(req, res);
    if (id !== null) res.json(await viewFor(d, id));
  });
  router.put('/profile/coding-key', async (req, res) => {
    const id = gate(req, res);
    if (id === null) return;
    const keys = d.multi() ? d.keys() : null;
    if (!keys) return void res.status(404).json({ error: 'Your own Claude API key is set on the hosted instance. This instance uses its own key.' });
    const key = (req.body as { key?: unknown } | undefined)?.key;
    if (typeof key !== 'string' || !key.trim()) return void res.status(400).json({ error: 'Paste your Claude API key.' });
    try {
      const out = await (d.save ?? saveApiKey)(keys, id, key);
      res.json({ ...(await viewFor(d, id)), projects: out.projects });
    } catch (err) { fail(res, err); }
  });
  router.delete('/profile/coding-key', async (req, res) => {
    const id = gate(req, res);
    if (id === null) return;
    const keys = d.multi() ? d.keys() : null;
    if (!keys) return void res.status(404).json({ error: 'Your own Claude API key is set on the hosted instance.' });
    try {
      await (d.remove ?? removeApiKey)(keys, id);
      res.json(await viewFor(d, id));
    } catch (err) { fail(res, err); }
  });
}
