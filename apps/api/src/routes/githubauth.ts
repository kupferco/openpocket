// GitHub App sign-in routes (OP T11): the callback, the install return and the "choose a
// project" screen. Pages are small server-rendered HTML like /authorize; no token is ever
// rendered, logged or put in a URL.
import { randomBytes } from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import { safeEqual, sign } from '../crypto.js';
import { checkAuthorize, issueCode, type AuthorizeParams, type IdentityProvider, type OAuthStore } from '../oauth.js';
import { GithubAppError, SESSION_TTL_MS, challengeOf, makeVerifier, packSession, packState, unpackSession, unpackState, type GithubApp } from '../githubapp.js';
import { createRepoForMe } from '../reposcreate.js';
import { chooseProject, completeSignIn, reposFor, type AppStore } from '../githubsignin.js';
import { allowedReturn, installedPath, isInstalledReturn, returnOrigin } from './githubinstall.js';

const STATE_COOKIE = 'openpocket_gh_state';
const RESUME_COOKIE = 'openpocket_gh_resume';
export const SESSION_COOKIE = 'openpocket_gh_session';

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}
const setCookie = (name: string, value: string, path: string, maxAgeS: number): string => `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeS}`;
export const clearCookie = (name: string, path: string): string => `${name}=; Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

// Where a direct (no Claude) sign-in may land. Anything else falls back to the account page.
export const SIGNIN_LANDINGS = ['/account', '/welcome', '/'];
// Also the GitHub App's install return (/github/installed?installation_id=..), so an install made while
// signed out comes back to the same URL after signing in.
export const isLanding = (v: unknown): v is string => typeof v === 'string' && (SIGNIN_LANDINGS.includes(v) || isInstalledReturn(v));
export const safeNext = (v: unknown): string => (isLanding(v) ? v : '/account');

const callbackUrl = (base: string): string => `${base}/auth/github/callback`;
const toQuery = (p: AuthorizeParams): Record<string, string> => ({
  client_id: p.clientId, redirect_uri: p.redirectUri, response_type: 'code', state: p.state ?? '', code_challenge: p.codeChallenge,
  code_challenge_method: 'S256', scope: p.scope ?? '',
});

// The identity provider /authorize offers: parks the request (state + PKCE) and goes to GitHub.
export function githubProvider(app: GithubApp, base: () => string): IdentityProvider {
  return {
    id: 'github',
    label: 'Sign in with GitHub',
    fields: [],
    authenticate: async () => null,
    async start(params) {
      const nonce = randomBytes(18).toString('base64url');
      const verifier = makeVerifier();
      const url = app.authorizeUrl({ redirectUri: callbackUrl(base()), state: packState(toQuery(params), nonce), codeChallenge: challengeOf(verifier) });
      return { url, cookies: [setCookie(STATE_COOKIE, `${nonce}.${verifier}`, '/auth/github', 600)] };
    },
  };
}

export function html(res: Response, status: number, title: string, body: string, css = ''): void {
  res.status(status)
    .setHeader('Content-Type', 'text/html; charset=utf-8')
    .setHeader('Cache-Control', 'no-store')
    .setHeader('X-Frame-Options', 'DENY')
    .setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>:root{color-scheme:light dark}body{font:16px system-ui,sans-serif;max-width:30rem;margin:8vh auto;padding:0 1rem}h1{font-size:1.3rem}h2{font-size:1.05rem;margin-top:1.6rem}ul{list-style:none;padding:0}li{display:flex;justify-content:space-between;align-items:center;gap:.8rem;padding:.6rem 0;border-bottom:1px solid #8884}button,a.btn{padding:.5rem .9rem;font:inherit;cursor:pointer}.err{color:#b00020}.muted{opacity:.75}${css}</style></head><body><h1>${esc(title)}</h1>${body}</body></html>`);
}

export interface GithubAuthDeps { app: GithubApp; store: AppStore; oauth: OAuthStore; signupGate?: (ip: string) => Promise<string | null>; base?: (req: Request) => string; template?: string }

export function githubAuthRoutes(deps: GithubAuthDeps): Router {
  const { app, store, oauth } = deps;
  const r = Router();
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  const base = (req: Request): string => deps.base?.(req) ?? (config.publicUrl || `${req.protocol}://${req.get('host')}`);
  const csrfOf = (req: Request): string => sign(`ghcsrf:${cookie(req, SESSION_COOKIE) ?? ''}`);

  const fail = (res: Response, status: number, msg: string): void => {
    html(res, status, 'Sign-in did not finish', `<p class="err" role="alert">${esc(msg)}</p><p class="muted">Go back to Claude and start the connection again.</p>`);
  };

  // Sign in to the Account page without Claude: the same flow with nothing parked, back to /account.
  r.get('/account/signin', (_req, res) => {
    const next = safeNext(_req.query.next);
    const nonce = randomBytes(18).toString('base64url');
    const verifier = makeVerifier();
    res.setHeader('Set-Cookie', setCookie(STATE_COOKIE, `${nonce}.${verifier}`, '/auth/github', 600));
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(303, app.authorizeUrl({ redirectUri: callbackUrl(base(_req)), state: packState({ next }, nonce), codeChallenge: challengeOf(verifier) }));
  });

  r.get('/auth/github/callback', async (req, res) => {
    const q = req.query as Record<string, unknown>;
    const str = (k: string): string => (typeof q[k] === 'string' ? (q[k] as string) : '');
    if (q.error) return fail(res, 400, 'GitHub sign-in was cancelled.');
    const code = str('code');
    if (!code) return fail(res, 400, 'GitHub did not send a code.');
    const redirectUri = callbackUrl(base(req));
    try {
      let parked: Record<string, string> | null = null;
      let verifier: string | undefined;
      const installReturn = /^\d+$/.test(str('installation_id')) && ['install', 'update'].includes(str('setup_action'));
      // An install started on a preview ("authorize during installation" sends it here, not to the Setup
      // URL): back to that preview, which records it for its own signed-in user.
      const target = returnOrigin(str('state'));
      if (target && installReturn) {
        if (allowedReturn(target, config.servicePrefix) && target !== base(req)) {
          res.setHeader('Cache-Control', 'no-store');
          return res.redirect(303, `${target}${installedPath(q)}`);
        }
      } else if (str('state')) {
        // Started from /authorize: the state must be ours, unexpired and bound to this browser.
        const [nonce, v] = (cookie(req, STATE_COOKIE) ?? '').split('.');
        const s = unpackState(str('state'), nonce);
        if (!s || !v) return fail(res, 400, 'This sign-in expired or came from another browser.');
        parked = s.p;
        verifier = v;
      } else if (!installReturn) {
        // The only callback without our state is GitHub's own "authorize during installation".
        return fail(res, 400, 'This sign-in is missing its state.');
      }
      const gate = deps.signupGate ? () => deps.signupGate!(req.ip ?? 'unknown') : undefined;
      if (parked?.next && isLanding(parked.next)) {
        const { userId } = await completeSignIn(app, store, code, redirectUri, verifier, gate);
        res.setHeader('Set-Cookie', [clearCookie(STATE_COOKIE, '/auth/github'), setCookie(SESSION_COOKIE, packSession(userId), '/', SESSION_TTL_MS / 1000)]);
        res.setHeader('Cache-Control', 'no-store');
        return res.redirect(303, parked.next);
      }
      const resumeCookie = cookie(req, RESUME_COOKIE);
      const resume = parked ?? (resumeCookie ? unpackState(resumeCookie, 'resume')?.p ?? null : null);
      const { userId, installations } = await completeSignIn(app, store, code, redirectUri, verifier, gate);
      const cookies = [clearCookie(STATE_COOKIE, '/auth/github'), setCookie(SESSION_COOKIE, packSession(userId), '/', SESSION_TTL_MS / 1000)];
      if (resume) cookies.push(setCookie(RESUME_COOKIE, packState(resume, 'resume'), '/', 3600));
      res.setHeader('Set-Cookie', cookies);
      res.setHeader('Cache-Control', 'no-store');
      // Back to Claude when the person already has a project; otherwise install / choose one first.
      if (resume && installations.length > 0 && (await store.projectCount(userId)) > 0) {
        const params = await checkAuthorize(oauth, resume);
        res.setHeader('Set-Cookie', [...cookies, clearCookie(RESUME_COOKIE, '/')]);
        return res.redirect(303, await issueCode(oauth, params, userId));
      }
      // Installed from the first-run journey (no Claude connection waiting): back to /welcome.
      return res.redirect(303, installations.length === 0 ? app.installUrl() : resume || !installReturn ? '/github/installed' : '/welcome');
    } catch (err) {
      // The sign-up limit: shown on the normal sign-in screen, same wording (OP #796).
      if (err instanceof GithubAppError && err.code === 'signup_limit') {
        res.setHeader('Set-Cookie', clearCookie(STATE_COOKIE, '/auth/github'));
        res.setHeader('Cache-Control', 'no-store');
        return res.redirect(303, `/?login=1&signup_limit=${encodeURIComponent(err.message)}`);
      }
      console.error('github callback failed', err instanceof GithubAppError ? err.code : 'error');
      return fail(res, err instanceof GithubAppError && err.code === 'inactive' ? 403 : 400, 'We could not finish signing you in with GitHub.');
    }
  });

  // GitHub's setup URL (and where the callback sends people who still need a project).
  r.get('/github/installed', async (req, res) => {
    const userId = unpackSession(cookie(req, SESSION_COOKIE));
    if (userId === null) return fail(res, 401, 'Sign in with GitHub first.');
    try {
      const choices = await reposFor(app, store, userId);
      const csrf = csrfOf(req);
      const repos = choices.flatMap((c) => c.repos.map((x) => ({ ...x, installationId: c.installationId })));
      html(res, 200, 'Choose a project', `${repos.length
        ? `<p>These are the repos you gave OpenPocket access to. Pick one to use.</p><ul>${repos.map((x) => `<li><span>${esc(x.fullName)}</span>
<form method="post" action="/github/projects"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="installation" value="${x.installationId}"><input type="hidden" name="repo" value="${esc(x.fullName)}"><button type="submit">Use this repo</button></form></li>`).join('')}</ul>`
        : '<p>No repos are selected yet.</p>'}
${(deps.template ?? config.starterTemplate) ? `<h2>Or start fresh</h2>
<form method="post" action="/github/repos/new"><input type="hidden" name="csrf" value="${esc(csrf)}"><label>Repo name <input name="name" required maxlength="100" pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="my-new-app"></label>
<button type="submit">Create a new repo for me</button></form>
<p class="muted">Copies the OpenPocket starter into your GitHub account, private.</p>` : ''}
<p class="muted"><a href="${esc(app.installUrl())}">Pick different repos on GitHub</a></p>`);
    } catch (err) {
      console.error('github installed failed', err instanceof GithubAppError ? err.code : 'error');
      fail(res, err instanceof GithubAppError && err.code === 'not_connected' ? 401 : 502, 'We could not read your repos from GitHub. Sign in with GitHub again.');
    }
  });

  r.post('/github/projects', form, async (req, res) => {
    const userId = unpackSession(cookie(req, SESSION_COOKIE));
    if (userId === null) return fail(res, 401, 'Sign in with GitHub first.');
    const b = (req.body ?? {}) as Record<string, string>;
    if (typeof b.csrf !== 'string' || !safeEqual(b.csrf, csrfOf(req))) return fail(res, 403, 'This page expired. Go back and try again.');
    try {
      const out = await chooseProject(app, store, userId, Number(b.installation), String(b.repo ?? ''));
      const resume = cookie(req, RESUME_COOKIE) && unpackState(cookie(req, RESUME_COOKIE)!, 'resume');
      html(res, 200, out.created ? 'Project added' : 'Project already added', `<p>${esc(String(b.repo))} is ready.</p>
${out.prUrl ? `<p>A pull request adds the OpenPocket marker and stack rules. Nothing was pushed to your main branch: <a href="${esc(out.prUrl)}">review it</a>.</p>` : ''}
${resume ? `<form method="post" action="/github/continue"><input type="hidden" name="csrf" value="${esc(csrfOf(req))}"><button type="submit">Continue to Claude</button></form>` : '<p>You can start tasks from Claude now.</p>'}`);
    } catch (err) {
      const msg = err instanceof GithubAppError || (err instanceof Error && err.name === 'LimitError') ? (err as Error).message : 'Something went wrong adding that repo.';
      if (!(err instanceof GithubAppError)) console.error('choose project failed', err instanceof Error ? err.name : 'error');
      fail(res, 400, msg);
    }
  });

  // "Create a new repo for me" (T14): a repo from the starter template, added as a project.
  r.post('/github/repos/new', form, async (req, res) => {
    const userId = unpackSession(cookie(req, SESSION_COOKIE));
    if (userId === null) return fail(res, 401, 'Sign in with GitHub first.');
    const b = (req.body ?? {}) as Record<string, string>;
    if (typeof b.csrf !== 'string' || !safeEqual(b.csrf, csrfOf(req))) return fail(res, 403, 'This page expired. Go back and try again.');
    try {
      const out = await createRepoForMe(app, store, userId, { name: String(b.name ?? ''), template: deps.template ?? config.starterTemplate });
      if (out.kind === 'template_link') {
        return html(res, 200, 'One tap on GitHub', `<p>GitHub did not let OpenPocket create the repo for you, so do it in one tap: use the template, then come back and choose the new repo.</p>
<p><a class="btn" href="${esc(out.templateUrl)}">Use this template on GitHub</a></p><p class="muted">After that, <a href="${esc(out.installUrl)}">give OpenPocket access to it</a>.</p>`);
      }
      if (out.kind === 'install_needed') {
        return html(res, 200, 'Repo created', `<p>${esc(out.fullName)} was created. Give OpenPocket access to it to finish.</p><p><a class="btn" href="${esc(out.installUrl)}">Install on GitHub</a></p>`);
      }
      const resume = cookie(req, RESUME_COOKIE) && unpackState(cookie(req, RESUME_COOKIE)!, 'resume');
      html(res, 200, 'Repo created', `<p>${esc(out.fullName)} was created and added as a project.</p>
${out.prUrl ? `<p>A pull request adds the OpenPocket marker and stack rules: <a href="${esc(out.prUrl)}">review it</a>.</p>` : ''}
${resume ? `<form method="post" action="/github/continue"><input type="hidden" name="csrf" value="${esc(csrfOf(req))}"><button type="submit">Continue to Claude</button></form>` : '<p>You can start tasks from Claude now.</p>'}`);
    } catch (err) {
      const msg = err instanceof GithubAppError ? err.message : err instanceof Error && err.name === 'LimitError' ? err.message : 'Something went wrong creating that repo.';
      if (!(err instanceof GithubAppError)) console.error('create repo failed', err instanceof Error ? err.name : 'error');
      fail(res, err instanceof GithubAppError && err.code === 'forbidden' ? 403 : 400, msg);
    }
  });

  // Finishes the parked Claude request after the project is chosen.
  r.post('/github/continue', form, async (req, res) => {
    const userId = unpackSession(cookie(req, SESSION_COOKIE));
    const b = (req.body ?? {}) as Record<string, string>;
    if (userId === null || typeof b.csrf !== 'string' || !safeEqual(b.csrf, csrfOf(req))) return fail(res, 403, 'This page expired. Go back and try again.');
    const parked = cookie(req, RESUME_COOKIE) ? unpackState(cookie(req, RESUME_COOKIE)!, 'resume') : null;
    if (!parked) return fail(res, 400, 'There is no Claude connection waiting. Start it again from Claude.');
    try {
      const params = await checkAuthorize(oauth, parked.p);
      res.setHeader('Set-Cookie', clearCookie(RESUME_COOKIE, '/'));
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(303, await issueCode(oauth, params, userId));
    } catch {
      fail(res, 400, 'The Claude connection request is no longer valid. Start it again from Claude.');
    }
  });

  return r;
}
