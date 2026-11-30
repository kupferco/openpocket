// The engine choice screen (OP T22, plan 3.1 step 7): two cards, Claude API key or GitHub Copilot with detection.
// Same signed GitHub session and CSRF as the Account page. The pasted key goes to `saveApiKey` and nowhere else:
// it is not logged, not stored, never rendered.
import express, { Router } from 'express';
import { safeEqual } from '../crypto.js';
import { ApiKeyError, removeApiKey, saveApiKey, type ApiKeyDeps } from '../apikey.js';
import { esc, html } from './githubauth.js';
import { accountCsrf, accountSession } from './account.js';

export interface EngineDeps {
  keys: ApiKeyDeps;
  /** Last four characters of the user's key, or null. */
  last4(userId: number): Promise<string | null>;
  userEngine(userId: number): Promise<string | null>;
  setUserEngine(userId: number, engine: string | null): Promise<void>;
  /** Is Copilot assignable on one of the user's repos? null = they have no repo yet / not checked. */
  copilotDetected(userId: number): Promise<{ repo: string; assignable: boolean } | null>;
  copilotDocs: string;
  /** Copilot chosen: the Vercel build command becomes the checks, by PR per project. */
  copilotSetup(userId: number): Promise<{ name: string; prUrl: string | null; note: string }[]>;
  actionsChecks(userId: number): Promise<boolean>;
  /** The optional GitHub Actions tests switch: writes or removes the workflow by PR per project. */
  setActionsChecks(userId: number, on: boolean): Promise<{ name: string; prUrl: string | null }[]>;
}

export const KEY_GUIDE = [
  'Open the Anthropic Console and create an API key (Settings, then API keys).',
  'Set a monthly spend limit on the key or workspace before you paste it (for example $20 to start), so a runaway task cannot cost more.',
  'Paste the key here. It is checked once, then written to your repo as a secret; OpenPocket never keeps it.',
];

export function engineRoutes(deps: EngineDeps): Router {
  const r = Router();
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  const gate = (req: express.Request): number | null => accountSession(req);

  r.get('/engine', async (req, res) => {
    const userId = gate(req);
    if (userId === null) return html(res, 401, 'Choose your coding engine', '<p>Sign in first.</p><p><a class="btn" href="/account/signin">Sign in with GitHub</a></p>');
    const [k, chosen, cp, actions] = await Promise.all([deps.last4(userId), deps.userEngine(userId), deps.copilotDetected(userId), deps.actionsChecks(userId)]);
    const csrf = esc(accountCsrf(req));
    const copilotLine = cp === null ? 'Add a project first and we will check whether Copilot is available on it.' : cp.assignable ? `Copilot found on ${esc(cp.repo)} ✔` : `Copilot is not enabled on ${esc(cp.repo)}. <a href="${esc(deps.copilotDocs)}">How to turn it on</a>.`;
    html(res, 200, 'Choose your coding engine', `<h2>Claude ${chosen === 'claude_actions' ? '(chosen)' : ''}</h2>
<p>Paste your Anthropic API key. Runs in your own GitHub Actions, no approval tap needed. You pay Anthropic for what it uses.</p>
<p>Claude API key: ${k ? `set (ends in ${esc(k)})` : 'not set'}</p>
<ol>${KEY_GUIDE.map((g) => `<li>${esc(g)}</li>`).join('')}</ol>
<p class="muted">Menu names in the Anthropic Console change: verify them before you rely on this text.</p>
<form method="post" action="/engine/api-key"><input type="hidden" name="csrf" value="${csrf}"><label>API key <input name="key" type="password" autocomplete="off" required></label> <button type="submit">Use this key</button></form>
${k ? `<form method="post" action="/engine/api-key/remove"><input type="hidden" name="csrf" value="${csrf}"><button type="submit">Remove the key</button></form>` : ''}
<h2>GitHub Copilot ${chosen === 'copilot' ? '(chosen)' : ''}</h2>
<p>Uses your Copilot plan. The free plan is limited; Copilot Pro is recommended.</p><p>${copilotLine}</p>
<p class="muted">Checks (typecheck, tests, build) run as your Vercel build, so no "Approve and run workflows" tap is needed.</p>
<form method="post" action="/engine/copilot"><input type="hidden" name="csrf" value="${csrf}"><button type="submit"${cp && !cp.assignable ? ' disabled' : ''}>Use Copilot</button></form>
<p>Also run the checks in GitHub Actions: ${actions ? 'on' : 'off'}. When on, each Copilot pull request waits for you to approve the workflows (GitHub's "Require approval for Copilot" setting; verify it in the repo settings), and the task links to it.</p>
<form method="post" action="/engine/copilot/actions-checks"><input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="on" value="${actions ? '0' : '1'}"><button type="submit">Turn ${actions ? 'off' : 'on'}</button></form>`);
  });

  const guarded = (handler: (userId: number, body: Record<string, string>, res: express.Response) => Promise<void>): express.RequestHandler => async (req, res) => {
    const userId = gate(req);
    if (userId === null) return void html(res, 401, 'Choose your coding engine', '<p>Sign in first.</p>');
    const body = (req.body ?? {}) as Record<string, string>;
    if (typeof body.csrf !== 'string' || !safeEqual(body.csrf, accountCsrf(req))) return void html(res, 403, 'Choose your coding engine', '<p class="err" role="alert">This page expired. Go back and try again.</p>');
    try {
      await handler(userId, body, res);
    } catch (err) {
      // Only our own plain messages are shown; the pasted key is never echoed.
      const status = err instanceof ApiKeyError ? err.status : 500;
      if (!(err instanceof ApiKeyError)) console.error('engine change failed', err instanceof Error ? err.name : 'error');
      html(res, status, 'Choose your coding engine', `<p class="err" role="alert">${esc(err instanceof ApiKeyError ? err.message : 'Something went wrong. Nothing was changed.')}</p><p><a href="/engine">Back</a></p>`);
    }
  };

  r.post('/engine/api-key', form, guarded(async (userId, b, res) => {
    const out = await saveApiKey(deps.keys, userId, String(b.key ?? ''));
    html(res, 200, 'Claude API key saved', `<p>The key (ends in ${esc(out.last4)}) is stored as a secret in ${out.projects.length} repo(s). It is not kept by OpenPocket.</p>
<p><a href="/welcome">Continue setup</a></p>
${out.projects.map((p) => `<p>${esc(p.name)}: ${p.prUrl ? `<a href="${esc(p.prUrl)}">review the workflow pull request</a> and merge it` : 'workflow already in place'}</p>`).join('')}`);
  }));

  r.post('/engine/api-key/remove', form, guarded(async (userId, _b, res) => {
    const n = await removeApiKey(deps.keys, userId);
    html(res, 200, 'Claude API key removed', `<p>The key was deleted from ${n} repo(s).</p><p><a href="/engine">Back</a></p>`);
  }));

  r.post('/engine/copilot', form, guarded(async (userId, _b, res) => {
    const cp = await deps.copilotDetected(userId);
    if (cp && !cp.assignable) throw new ApiKeyError(400, 'Copilot is not enabled on your repo yet, so it cannot be chosen.');
    await deps.setUserEngine(userId, 'copilot');
    const setup = await deps.copilotSetup(userId);
    html(res, 200, 'Copilot chosen', `<p>New tasks will go to GitHub Copilot.</p><p><a href="/welcome">Continue setup</a></p>${setup.map((p) => `<p>${esc(p.name)}: ${esc(p.note)}${p.prUrl ? ` <a href="${esc(p.prUrl)}">Review it</a>.` : ''}</p>`).join('')}<p><a href="/engine">Back</a></p>`);
  }));

  r.post('/engine/copilot/actions-checks', form, guarded(async (userId, b, res) => {
    const on = b.on === '1';
    const out = await deps.setActionsChecks(userId, on);
    html(res, 200, `Actions checks ${on ? 'on' : 'off'}`, `${out.map((p) => `<p>${esc(p.name)}: ${p.prUrl ? `<a href="${esc(p.prUrl)}">review the pull request</a>` : 'nothing to change'}</p>`).join('')}<p><a href="/engine">Back</a></p>`);
  }));

  return r;
}
