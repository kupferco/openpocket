import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { packSession, type GithubApp, type Installation } from './githubapp.js';
import { afterSignIn } from './previewfresh.js';
import { safeNext } from './routes/githubauth.js';
import {
  PREVIEW_INSTALL_BASE, allowedReturn, githubFallbackRoutes, githubInstallRoutes, installLink, installedPath, returnOrigin, returnState, type GithubInstallDeps,
} from './routes/githubinstall.js';

const PREVIEW = 'https://viber-preview-500-abc123def-ew.a.run.app';
const session = (id: number): string => `openpocket_gh_session=${encodeURIComponent(packSession(id))}`;

async function serve(over: Partial<GithubInstallDeps>, fallback = false) {
  const saved: { userId: number; i: Installation }[] = [];
  const deps: GithubInstallDeps = {
    app: null, githubSignIn: false, isPreview: true, servicePrefix: 'viber', publicUrl: 'https://op.example.com',
    store: { async saveInstallation(userId, i) { saved.push({ userId, i }); } },
    async login() { return 'new-user'; },
    ...over,
  };
  const web = express();
  web.use(githubInstallRoutes(deps));
  if (fallback) web.use(githubFallbackRoutes());
  const server = createServer(web).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, cookie?: string) => fetch(`${base}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  return { saved, get, close: () => server.close() };
}

test('the GitHub install return is served: signed in -> recorded -> /welcome, never a 404', async () => {
  const s = await serve({});
  try {
    const res = await s.get('/github/installed?installation_id=123&setup_action=install', session(7));
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/welcome');
    assert.equal(s.saved.length, 1, 'the preview records a fake installation for the signed-in user');
    assert.equal(s.saved[0]!.userId, 7);
    assert.equal(s.saved[0]!.i.installationId, PREVIEW_INSTALL_BASE + 7, 'the id from the query is never trusted');
  } finally { s.close(); }
});

test('signed out: sign in first, then back to the same URL', async () => {
  const pre = await serve({});
  try {
    const res = await pre.get('/github/installed?installation_id=123&setup_action=install');
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/', 'no GitHub sign-in on a preview: the web login');
    assert.match(res.headers.get('set-cookie') ?? '', /openpocket_return=%2Fgithub%2Finstalled%3Finstallation_id%3D123%26setup_action%3Dinstall/);
    assert.equal(afterSignIn('/github/installed?installation_id=123&setup_action=install'), '/github/installed?installation_id=123&setup_action=install');
    assert.equal(afterSignIn('https://evil.example/'), '/welcome');
    assert.equal(pre.saved.length, 0);
  } finally { pre.close(); }
  const multi = await serve({ githubSignIn: true, isPreview: false });
  try {
    const res = await multi.get('/github/installed?installation_id=123&setup_action=install');
    assert.equal(res.headers.get('location'), `/account/signin?next=${encodeURIComponent('/github/installed?installation_id=123&setup_action=install')}`);
    assert.equal(safeNext('/github/installed?installation_id=123&setup_action=install'), '/github/installed?installation_id=123&setup_action=install', 'sign-in accepts it as a landing');
    assert.equal(safeNext('/github/installed/../admin'), '/account');
  } finally { multi.close(); }
});

test('with the GitHub App: installations are read from GitHub with the user token', async () => {
  const listed: string[] = [];
  const app = {
    async listInstallations(token: string) { listed.push(token); return [{ installationId: 77, accountLogin: 'acme', repositorySelection: 'selected', suspended: false }]; },
  } as unknown as GithubApp;
  const s = await serve({
    app, githubSignIn: true, isPreview: false,
    store: {
      saveInstallation: async () => undefined,
      async loadConnection(userId) { return userId === 5 ? { accessToken: 'ghu_x', refreshToken: null, expiresAt: null } : null; },
    },
  });
  try {
    const ok = await s.get('/github/installed?installation_id=77&setup_action=install', session(5));
    assert.equal(ok.headers.get('location'), '/welcome');
    assert.deepEqual(listed, ['ghu_x']);
    const resume = await s.get('/github/installed?installation_id=77&setup_action=install', `${session(5)}; openpocket_gh_resume=x`);
    assert.equal(resume.headers.get('location'), '/github/installed', 'a waiting Claude connection goes on to the chooser');
    const lost = await s.get('/github/installed?installation_id=77&setup_action=install', session(6));
    assert.match(lost.headers.get('location') ?? '', /^\/account\/signin\?next=/, 'no GitHub connection: sign in again');
  } finally { s.close(); }
});

test('an install started on a preview is sent back there from production', async () => {
  const s = await serve({ isPreview: false });
  try {
    const st = encodeURIComponent(returnState(PREVIEW));
    const res = await s.get(`/github/installed?installation_id=123&setup_action=install&state=${st}`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), `${PREVIEW}/github/installed?installation_id=123&setup_action=install`);
    const evil = await s.get(`/github/installed?installation_id=123&setup_action=install&state=${encodeURIComponent(returnState('https://evil.example'))}`);
    assert.equal(evil.headers.get('location'), '/', 'other hosts are never redirected to');
  } finally { s.close(); }
  assert.equal(returnOrigin(returnState(PREVIEW)), PREVIEW);
  assert.equal(allowedReturn(PREVIEW, 'viber'), true);
  assert.equal(allowedReturn('https://viber-preview-500-1234.europe-west1.run.app', 'viber'), true);
  assert.equal(allowedReturn('https://viber-preview-500-x.run.app.evil.com', 'viber'), false);
  assert.equal(allowedReturn('http://viber-preview-500-x.a.run.app', 'viber'), false);
  assert.equal(allowedReturn('https://other-preview-500-x.a.run.app', 'viber'), false);
  assert.equal(installedPath({ installation_id: '1', setup_action: 'install', state: 'x', evil: 'y' }), '/github/installed?installation_id=1&setup_action=install');
});

test('install link: GitHub with the return state off production, simulated without the App', () => {
  const app = { installUrl: () => 'https://github.com/apps/op/installations/new' };
  assert.equal(installLink(app, 'https://op.example.com', 'https://op.example.com'), 'https://github.com/apps/op/installations/new');
  assert.equal(installLink(app, PREVIEW, 'https://op.example.com'), `https://github.com/apps/op/installations/new?state=${encodeURIComponent(returnState(PREVIEW))}`);
  assert.equal(installLink(null, PREVIEW, ''), '/github/installed?setup_action=install');
});

test('without the GitHub App the chooser and sign-in links answer instead of 404', async () => {
  const s = await serve({}, true);
  try {
    const chooser = await s.get('/github/installed');
    assert.equal(chooser.status, 200);
    assert.match(await chooser.text(), /Back to setup/);
    const signin = await s.get('/account/signin?next=/welcome');
    assert.equal(signin.status, 303);
    assert.equal(signin.headers.get('location'), '/');
  } finally { s.close(); }
});
