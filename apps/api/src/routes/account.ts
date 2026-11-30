// The Account page (OP T15): "me", server-rendered like the project chooser and behind the same
// signed GitHub session cookie. Disconnect is a CSRF-protected form. Tokens are never rendered.
import express, { Router, type Request } from 'express';
import { safeEqual, sign } from '../crypto.js';
import { unpackSession } from '../githubapp.js';
import { accountView, disconnect, type AccountStore, type ProviderRevoke } from '../account.js';
import { assetLinks, blockerText, deletionBlockers, type DeleteStore } from '../accountdelete.js';
import { SESSION_COOKIE, clearCookie, cookie, esc, html } from './githubauth.js';

export interface AccountDeps { store: AccountStore; providerRevoke: ProviderRevoke; del: DeleteStore; enqueueDeletion(userId: number): Promise<void> }

const STATUS_WORDS: Record<string, string> = { connected: 'Connected', revoked: 'Disconnected', error: 'Needs reconnecting', not_connected: 'Not connected' };

export const accountCsrf = (req: Request): string => sign(`ghcsrf:${cookie(req, SESSION_COOKIE) ?? ''}`);
export const accountSession = (req: Request): number | null => unpackSession(cookie(req, SESSION_COOKIE));

export function accountRoutes(deps: AccountDeps): Router {
  const r = Router();
  const form = express.urlencoded({ extended: false, limit: '20kb' });

  const needSignIn = (res: Parameters<typeof html>[0]): void => html(res, 401, 'Account', '<p>Sign in to see your account.</p><p><a class="btn" href="/account/signin">Sign in with GitHub</a></p>');

  r.get('/account', async (req, res) => {
    const userId = accountSession(req);
    if (userId === null) return needSignIn(res);
    const v = await accountView(deps.store, userId);
    if (!v) return needSignIn(res);
    const csrf = accountCsrf(req);
    const rows = v.connections.map((c) => `<li><span><strong>${esc(c.label)}</strong><br><span class="muted">${esc(STATUS_WORDS[c.status] ?? c.status)}${c.since ? `, since ${esc(c.since.slice(0, 10))}` : ''}</span></span>${
      c.canDisconnect
        ? `<form method="post" action="/account/disconnect"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="connection" value="${c.connectionId}"><button type="submit">Disconnect</button></form>`
        : c.provider === 'github' ? '<a class="btn" href="/account/signin">Reconnect</a>' : ''}</li>`).join('');
    html(res, 200, 'Account', `<p>${esc(v.profile.name ?? v.profile.login)} <span class="muted">(${esc(v.profile.login)})</span></p>
<h2>Connected accounts</h2><ul>${rows}</ul>
<p class="muted">Disconnecting deletes OpenPocket's stored tokens and pauses the tasks that need them. They resume when you reconnect.</p>
<h2>Coding engine</h2><p>Default engine: ${esc(v.engine.default ?? 'not chosen yet')}<br>Claude API key: ${v.engine.apiKey.set ? `set (ends in ${esc(v.engine.apiKey.last4 ?? '')})` : 'not set'}</p>
<h2>Delete my account</h2><p><a href="/account/delete">Delete my account</a></p>
<h2>Recent activity</h2><ul>${v.audit.map((a) => `<li><span>${esc(a.action)}: ${esc(a.detail)}</span><span class="muted">${esc(a.at.slice(0, 16).replace('T', ' '))}</span></li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul>`);
  });

  r.post('/account/disconnect', form, async (req, res) => {
    const userId = accountSession(req);
    if (userId === null) return needSignIn(res);
    const b = (req.body ?? {}) as Record<string, string>;
    if (typeof b.csrf !== 'string' || !safeEqual(b.csrf, accountCsrf(req))) return html(res, 403, 'Account', '<p class="err" role="alert">This page expired. Go back and try again.</p>');
    await disconnect(deps.store, userId, Number(b.connection), deps.providerRevoke);
    res.redirect(303, '/account');
  });

  // Delete my account (T16): confirm in the browser, by typing your GitHub name. The MCP tool only points here.
  r.get('/account/delete', async (req, res) => {
    const userId = accountSession(req);
    if (userId === null) return needSignIn(res);
    const v = await accountView(deps.store, userId);
    if (!v) return needSignIn(res);
    const blockers = await deletionBlockers(deps.del, userId);
    if (blockers.length) return html(res, 409, 'Delete my account', `<p class="err" role="alert">${esc(blockerText(blockers))}</p>`);
    const links = assetLinks(await deps.del.assets(userId));
    html(res, 200, 'Delete my account', `<p>This revokes OpenPocket's access, stops your running tasks and deletes your OpenPocket data: projects, tasks, history, settings and connections. It cannot be undone.</p>
<p><strong>Not touched</strong> (they stay yours): ${links.length ? `<ul>${links.map((l) => `<li><span>${esc(l.kind)}: <a href="${esc(l.url)}">${esc(l.label)}</a></span></li>`).join('')}</ul>` : 'you have no projects.'}</p>
<form method="post" action="/account/delete"><input type="hidden" name="csrf" value="${esc(accountCsrf(req))}"><label>Type <strong>${esc(v.profile.login)}</strong> to confirm <input name="confirm" autocomplete="off" required></label>
<button type="submit">Delete my account</button></form>`);
  });

  r.post('/account/delete', form, async (req, res) => {
    const userId = accountSession(req);
    if (userId === null) return needSignIn(res);
    const b = (req.body ?? {}) as Record<string, string>;
    if (typeof b.csrf !== 'string' || !safeEqual(b.csrf, accountCsrf(req))) return html(res, 403, 'Delete my account', '<p class="err" role="alert">This page expired. Go back and try again.</p>');
    const v = await accountView(deps.store, userId);
    if (!v || String(b.confirm ?? '').trim().toLowerCase() !== v.profile.login.toLowerCase()) return html(res, 400, 'Delete my account', '<p class="err" role="alert">The name did not match. Nothing was deleted.</p>');
    const blockers = await deletionBlockers(deps.del, userId);
    if (blockers.length) return html(res, 409, 'Delete my account', `<p class="err" role="alert">${esc(blockerText(blockers))}</p>`);
    const links = assetLinks(await deps.del.assets(userId)); // read before the rows go
    await deps.enqueueDeletion(userId);
    res.setHeader('Set-Cookie', clearCookie(SESSION_COOKIE, '/'));
    html(res, 202, 'Your account is being deleted', `<p>It takes a moment. You will get a confirmation. Your GitHub repos, Vercel projects and Neon databases were not touched:</p>
${links.length ? `<ul>${links.map((l) => `<li><span>${esc(l.kind)}: <a href="${esc(l.url)}">${esc(l.label)}</a></span></li>`).join('')}</ul>` : ''}`);
  });

  return r;
}
