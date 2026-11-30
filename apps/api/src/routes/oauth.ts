// OAuth endpoints for the MCP connector (OP T10): metadata, dynamic client registration,
// /authorize (the sign-in page) and the token endpoint. Logic is in ../oauth.ts.
import { randomBytes } from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import { safeEqual, sign } from '../crypto.js';
import {
  OAuthError, authenticateBearer, checkAuthorize, exchange, getProvider, issueCode, listProviders,
  registerClient, revokeToken, type AuthorizeParams, type OAuthStore,
} from '../oauth.js';

export const issuer = (req: Request): string => config.publicUrl || `${req.protocol}://${req.get('host')}`;

const CSRF_COOKIE = 'openpocket_csrf';
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Sign-in attempts per address: a wrong password costs one, ten in ten minutes locks it for the window.
const attempts = new Map<string, number[]>();
const WINDOW = 10 * 60_000;
const MAX_FAILS = 10;
const locked = (key: string): boolean => (attempts.get(key) ?? []).filter((t) => t > Date.now() - WINDOW).length >= MAX_FAILS;
const failed = (key: string): void => void attempts.set(key, [...(attempts.get(key) ?? []).filter((t) => t > Date.now() - WINDOW), Date.now()]);
export const resetAttempts = (): void => attempts.clear();

// Registrations per address (the endpoint is open by design).
const registrations = new Map<string, number[]>();
const REG_MAX = 30;

function oauthError(res: Response, err: unknown): void {
  if (err instanceof OAuthError) {
    res.status(err.status).setHeader('Cache-Control', 'no-store').json({ error: err.code, error_description: err.message });
    return;
  }
  console.error('oauth error', err);
  res.status(500).json({ error: 'server_error' });
}

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

const PARAM_KEYS = ['client_id', 'redirect_uri', 'response_type', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'];

function page(req: Request, res: Response, params: Record<string, string>, message?: string): void {
  const nonce = randomBytes(18).toString('base64url');
  res.setHeader('Set-Cookie', `${CSRF_COOKIE}=${nonce}; Path=/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=900`);
  const hidden = PARAM_KEYS.filter((k) => params[k]).map((k) => `<input type="hidden" name="${k}" value="${esc(params[k]!)}">`).join('');
  const forms = listProviders().map((p) => `
    <form method="post" action="/authorize">
      ${hidden}
      <input type="hidden" name="csrf" value="${esc(sign(`csrf:${nonce}`))}">
      <input type="hidden" name="provider" value="${esc(p.id)}">
      ${p.fields.map((f) => `<label>${esc(f.label)}<input name="${esc(f.name)}" type="${f.type}" autocomplete="${f.type === 'password' ? 'current-password' : 'username'}" required></label>`).join('')}
      <button type="submit">${esc(p.label)}</button>
    </form>`).join('');
  res.status(message ? 401 : 200)
    .setHeader('Content-Type', 'text/html; charset=utf-8')
    .setHeader('Cache-Control', 'no-store')
    .setHeader('X-Frame-Options', 'DENY')
    .setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to OpenPocket</title>
<style>:root{color-scheme:light dark}body{font:16px system-ui,sans-serif;max-width:22rem;margin:12vh auto;padding:0 1rem}h1{font-size:1.3rem}label{display:block;margin:.8rem 0}input{display:block;width:100%;box-sizing:border-box;padding:.6rem;margin-top:.3rem;font:inherit}button{padding:.6rem 1rem;font:inherit;width:100%}.err{color:#b00020}</style></head>
<body><h1>Sign in to OpenPocket</h1><p>Claude is asking to connect to your OpenPocket.</p>${listProviders().some((p) => p.start) ? '<p>We use GitHub only to find your repos and open pull requests.</p>' : ''}${message ? `<p class="err" role="alert">${esc(message)}</p>` : ''}${forms || '<p>No sign-in method is available.</p>'}</body></html>`);
}

export function oauthRoutes(store: OAuthStore): Router {
  const r = Router();
  const form = express.urlencoded({ extended: false, limit: '20kb' });

  r.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => {
    res.json({
      resource: `${issuer(req)}/mcp`,
      authorization_servers: [issuer(req)],
      bearer_methods_supported: ['header'],
    });
  });

  r.get('/.well-known/oauth-authorization-server', (req, res) => {
    const base = issuer(req);
    res.json({
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  });

  r.post('/oauth/register', async (req, res) => {
    const ip = req.ip ?? '';
    const recent = (registrations.get(ip) ?? []).filter((t) => t > Date.now() - 3600_000);
    if (recent.length >= REG_MAX) {
      res.status(429).json({ error: 'temporarily_unavailable', error_description: 'Too many registrations, try again later' });
      return;
    }
    registrations.set(ip, [...recent, Date.now()]);
    try {
      res.status(201).setHeader('Cache-Control', 'no-store').json(await registerClient(store, req.body));
    } catch (err) {
      oauthError(res, err);
    }
  });

  r.get('/authorize', async (req, res) => {
    try {
      await checkAuthorize(store, req.query);
    } catch (err) {
      // Never redirect on a bad client or redirect URI: show it.
      res.status(400).setHeader('Content-Type', 'text/plain; charset=utf-8').send(err instanceof OAuthError ? err.message : 'Bad request');
      return;
    }
    const params = Object.fromEntries(PARAM_KEYS.map((k) => [k, typeof req.query[k] === 'string' ? (req.query[k] as string) : '']));
    page(req, res, params);
  });

  r.post('/authorize', form, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, string>;
    let params: AuthorizeParams;
    try {
      params = await checkAuthorize(store, body);
    } catch (err) {
      res.status(400).setHeader('Content-Type', 'text/plain; charset=utf-8').send(err instanceof OAuthError ? err.message : 'Bad request');
      return;
    }
    const nonce = cookie(req, CSRF_COOKIE);
    if (!nonce || typeof body.csrf !== 'string' || !safeEqual(body.csrf, sign(`csrf:${nonce}`))) {
      res.status(403).setHeader('Content-Type', 'text/plain; charset=utf-8').send('This page expired. Go back and try again.');
      return;
    }
    const key = req.ip ?? '';
    if (locked(key)) {
      res.status(429).setHeader('Content-Type', 'text/plain; charset=utf-8').send('Too many attempts. Wait a few minutes.');
      return;
    }
    const provider = getProvider(String(body.provider ?? ''));
    if (provider?.start) {
      // Redirect provider: the nonce is spent, the request is parked and the person leaves for the provider.
      try {
        const go = await provider.start(params);
        res.setHeader('Set-Cookie', [`${CSRF_COOKIE}=; Path=/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=0`, ...go.cookies]);
        res.setHeader('Cache-Control', 'no-store');
        res.redirect(303, go.url);
      } catch (err) {
        console.error('sign-in provider failed', provider.id, err instanceof Error ? err.name : 'error');
        page(req, res, Object.fromEntries(PARAM_KEYS.map((k) => [k, typeof body[k] === 'string' ? body[k]! : ''])), 'Sign-in is not available right now.');
      }
      return;
    }
    const userId = provider ? await provider.authenticate(body) : null;
    if (userId === null) {
      failed(key);
      page(req, res, Object.fromEntries(PARAM_KEYS.map((k) => [k, typeof body[k] === 'string' ? body[k]! : ''])), 'Those details did not work.');
      return;
    }
    // The nonce is single use.
    res.setHeader('Set-Cookie', `${CSRF_COOKIE}=; Path=/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(303, await issueCode(store, params, userId));
  });

  r.post('/oauth/token', form, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store').setHeader('Pragma', 'no-cache').json(await exchange(store, req.body ?? {}));
    } catch (err) {
      oauthError(res, err);
    }
  });

  r.post('/oauth/revoke', form, async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    if (token) await revokeToken(store, token).catch(() => undefined);
    res.status(200).end(); // RFC 7009: always 200
  });

  return r;
}

// For the MCP endpoint: the bearer token's user, or null.
export async function bearerUser(store: OAuthStore, req: Request): Promise<{ userId: number } | null> {
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '');
  return m ? authenticateBearer(store, m[1]!) : null;
}

export function challenge(req: Request, res: Response): void {
  res.status(401)
    .setHeader('WWW-Authenticate', `Bearer resource_metadata="${issuer(req)}/.well-known/oauth-protected-resource"`)
    .json({ error: 'unauthorized', error_description: 'Authorization needed' });
}
