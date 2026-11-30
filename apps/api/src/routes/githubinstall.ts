// GitHub App post-install return (the App's Setup URL, /github/installed?installation_id=..&setup_action=..).
// Mounted on every instance, before the "choose a project" page, so the return never lands on a 404:
//  - The App has one Setup URL (production). An install started on a preview carries `state=return_<origin>`;
//    production sends the person back to that preview's /github/installed (allow-listed hosts only).
//  - Signed in: the installation is recorded (read from GitHub with the user's token, never trusted from the
//    query; previews have no GitHub, so they record a fake one), then back to /welcome (or the chooser when a
//    Claude connection is waiting).
//  - Not signed in: sign in first, then back to the same URL.
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { GithubApp } from '../githubapp.js';
import { GithubAppError } from '../githubapp.js';
import { userToken, type AppStore } from '../githubsignin.js';
import { SESSION_COOKIE, clearCookie, cookie, html } from './githubauth.js';
import { unpackSession } from '../githubapp.js';

export const RETURN_PREFIX = 'return_';
export const RETURN_COOKIE = 'openpocket_return';
const RESUME_COOKIE = 'openpocket_gh_resume';
// Previews never talk to GitHub: their fake installation ids sit far above real ones, one per user.
export const PREVIEW_INSTALL_BASE = 9_000_000_000;

export const originOf = (req: Request): string => `${req.protocol}://${req.get('host')}`;

// The state GitHub hands back to the Setup URL / callback: where the install was started.
export const returnState = (origin: string): string => `${RETURN_PREFIX}${Buffer.from(origin).toString('base64url')}`;

export function returnOrigin(state: unknown): string | null {
  if (typeof state !== 'string' || !state.startsWith(RETURN_PREFIX)) return null;
  try { return Buffer.from(state.slice(RETURN_PREFIX.length), 'base64url').toString(); } catch { return null; }
}

// Only OpenPocket's own per-task previews (Cloud Run, `<prefix>-preview-<n>-...run.app`) may be sent back to.
export function allowedReturn(origin: string | null, servicePrefix: string): boolean {
  if (!origin) return false;
  const p = servicePrefix.replace(/[^a-z0-9-]/gi, '');
  return new RegExp(`^https://${p}-preview-\\d+-[a-z0-9-]+(\\.[a-z0-9-]+)*\\.run\\.app$`).test(origin);
}

// The install link /welcome shows. Without a GitHub App (previews) the install is simulated on this host.
export function installLink(app: Pick<GithubApp, 'installUrl'> | null, origin: string, publicUrl: string): string {
  if (!app) return '/github/installed?setup_action=install';
  const url = app.installUrl();
  return origin && publicUrl && origin !== publicUrl ? `${url}?state=${encodeURIComponent(returnState(origin))}` : url;
}

// Same URL, without the state (so a relayed request never relays again).
export function installedPath(q: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const k of ['installation_id', 'setup_action']) if (typeof q[k] === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(q[k] as string)) p.set(k, q[k] as string);
  const s = p.toString();
  return `/github/installed${s ? `?${s}` : ''}`;
}

export const isInstalledReturn = (v: unknown): v is string => typeof v === 'string' && /^\/github\/installed(\?[A-Za-z0-9_=&-]*)?$/.test(v);

export interface GithubInstallDeps {
  app: GithubApp | null;
  store: Pick<AppStore, 'saveInstallation'> & Partial<AppStore>;
  // GitHub sign-in exists here (multi mode with the App): /account/signin?next=... is served.
  githubSignIn: boolean;
  isPreview: boolean;
  servicePrefix: string;
  publicUrl: string;
  login(userId: number): Promise<string | null>;
}

const setReturn = (v: string): string => `${RETURN_COOKIE}=${encodeURIComponent(v)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=900`;

export function githubInstallRoutes(deps: GithubInstallDeps): Router {
  const r = Router();

  const signIn = (res: Response, back: string): void => {
    res.setHeader('Cache-Control', 'no-store');
    if (deps.githubSignIn) return void res.redirect(303, `/account/signin?next=${encodeURIComponent(back)}`);
    // No GitHub sign-in here (previews, single mode): the web app's login, then back via a short cookie.
    res.setHeader('Set-Cookie', setReturn(back));
    res.redirect(303, '/');
  };

  const record = async (userId: number): Promise<'ok' | 'signin'> => {
    if (deps.app && deps.store.loadConnection) {
      try {
        const token = await userToken(deps.app, deps.store as AppStore, userId);
        for (const i of await deps.app.listInstallations(token)) await deps.store.saveInstallation(userId, i);
        return 'ok';
      } catch (err) {
        if (err instanceof GithubAppError && ['not_connected', 'bad_credentials'].includes(err.code)) return 'signin';
        throw err;
      }
    }
    if (deps.isPreview) {
      const login = (await deps.login(userId)) ?? 'preview';
      await deps.store.saveInstallation(userId, { installationId: PREVIEW_INSTALL_BASE + userId, accountLogin: login, repositorySelection: 'selected', suspended: false });
    }
    return 'ok';
  };

  // Shared by the Setup URL and the stateless install callback.
  r.get('/github/installed', async (req: Request, res: Response, next: NextFunction) => {
    const q = req.query as Record<string, unknown>;
    const back = installedPath(q);
    const target = returnOrigin(q.state);
    if (target && target !== originOf(req) && allowedReturn(target, deps.servicePrefix)) {
      res.setHeader('Cache-Control', 'no-store');
      return void res.redirect(303, `${target}${back}`);
    }
    // Without install parameters this is the "choose a project" page (githubauth.ts or the fallback below).
    if (typeof q.installation_id !== 'string' && typeof q.setup_action !== 'string') return next();
    const userId = unpackSession(cookie(req, SESSION_COOKIE));
    if (userId === null) return signIn(res, back);
    try {
      if ((await record(userId)) === 'signin') return signIn(res, back);
    } catch (err) {
      console.error('github install return failed', err instanceof GithubAppError ? err.code : 'error');
      return html(res, 502, 'Could not finish the install', '<p class="err" role="alert">GitHub installed OpenPocket, but we could not read it back. Try again in a minute.</p><p><a href="/welcome">Back to setup</a></p>');
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', clearCookie(RETURN_COOKIE, '/'));
    res.redirect(303, cookie(req, RESUME_COOKIE) ? '/github/installed' : '/welcome');
  });

  return r;
}

// Where there is no GitHub App (previews, single mode) the chooser and GitHub sign-in are not mounted;
// these answer instead of a 404.
export function githubFallbackRoutes(): Router {
  const r = Router();
  r.get('/github/installed', (_req, res) => html(res, 200, 'Choose a project', '<p>This copy of OpenPocket is not connected to a GitHub App, so it cannot list your repos. Previews never talk to GitHub.</p><p><a class="btn" href="/welcome">Back to setup</a></p>'));
  r.get('/account/signin', (req, res) => {
    const next = typeof req.query.next === 'string' ? req.query.next : '/welcome';
    res.setHeader('Cache-Control', 'no-store');
    if (next === '/welcome' || isInstalledReturn(next)) res.setHeader('Set-Cookie', setReturn(next));
    res.redirect(303, '/');
  });
  return r;
}
