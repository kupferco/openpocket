// Preview only: a second test login that is a brand-new user with no projects, so the hosted signup and
// first-run journey (/welcome) can be reviewed. Every tap makes a fresh fake user (is_test). The normal
// test login is unchanged. Off in every environment but a preview.
import { Router } from 'express';
import { pool } from './db.js';
import { csrfGuard } from './routes/admin.js';
import { SESSION_COOKIE, clearCookie, cookie } from './routes/githubauth.js';
import { RETURN_COOKIE, isInstalledReturn } from './routes/githubinstall.js';
import { SESSION_TTL_MS, packSession } from './githubapp.js';

export const FRESH_LOGIN_PATH = '/preview/fresh-user';

// Previews run in single mode (admin test login), so the mode does not matter: only the environment does.
export function freshLoginEnabled(env: string, _mode?: string): boolean {
  return env === 'preview';
}

export async function createFreshTestUser(query: (sql: string, params: unknown[]) => Promise<unknown> = (s, p) => pool.query(s, p)): Promise<number> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const r = (await query(
    `INSERT INTO users (login, name, is_test) VALUES ($1, $2, TRUE) RETURNING id`,
    [`preview-new-${suffix}`, 'New test user'],
  )) as { rows: { id: string | number }[] };
  return Number(r.rows[0]!.id);
}

// Signed out at the GitHub install return: back to that URL after the test login (githubinstall.ts).
export const afterSignIn = (ret: string | undefined): string => (isInstalledReturn(ret) ? ret : '/welcome');

export function previewFreshRoutes(): Router {
  const r = Router();
  // POST so a crawler or prefetch can't make users; the web page posts it.
  r.post(FRESH_LOGIN_PATH, csrfGuard, async (req, res) => {
    try {
      const id = await createFreshTestUser();
      res.setHeader('Set-Cookie', [`${SESSION_COOKIE}=${encodeURIComponent(packSession(id))}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`, clearCookie(RETURN_COOKIE, '/')]);
      res.json({ ok: true, next: afterSignIn(cookie(req, RETURN_COOKIE)) });
    } catch {
      res.status(500).json({ error: 'Could not make a test user' });
    }
  });
  return r;
}
