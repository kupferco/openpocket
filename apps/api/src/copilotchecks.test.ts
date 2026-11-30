import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { ACTIONS_CHECKS_FILE, approveChecksDetail, buildCheckCommand, checksWorkflow, setActionsChecks, setupBuildChecks, vercelChecks, withBuildCheck } from './copilotchecks.js';
import { GithubApp, type Fetch } from './githubapp.js';

const starter = fileURLToPath(new URL('../../../templates/starter/', import.meta.url));
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const app = (http: Fetch) => new GithubApp({ appId: '1', slug: 'op', clientId: 'c', clientSecret: 's', privateKey: PEM }, http);
const repo = { fullName: 'acme/shop', owner: 'acme', name: 'shop', defaultBranch: 'main', private: true };

test('the starter runs the checks as its Vercel build command', () => {
  const pkg = JSON.parse(readFileSync(join(starter, 'package.json'), 'utf8'));
  const vercel = JSON.parse(readFileSync(join(starter, 'vercel.json'), 'utf8'));
  assert.equal(pkg.scripts['build:check'], 'npm run typecheck && npm test && npm run build');
  assert.equal(vercel.buildCommand, 'npm run build:check');
});

test('a failing typecheck fails build:check in the starter (and a clean copy passes the typecheck step)', { skip: !existsSync(join(starter, 'node_modules')) && 'needs templates/starter installed (npm ci there); CI installs it in the starter job' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'op-starter-'));
  try {
    cpSync(starter, dir, { recursive: true, filter: (s) => !s.includes('node_modules') });
    // Reuse the starter's installed tooling instead of installing again.
    symlinkSync(join(starter, 'node_modules'), join(dir, 'node_modules'));
    const run = () => execFileSync('npm', ['run', 'typecheck'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
    run();
    writeFileSync(join(dir, 'src', 'broken.ts'), 'export const n: number = "not a number";\n');
    assert.throws(run, (e: { status?: number; stdout?: string }) => e.status !== 0 && /TS2322/.test(String(e.stdout)));
    // build:check is typecheck first, so the Vercel build stops there.
    assert.ok(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts['build:check'].startsWith('npm run typecheck &&'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the build command: build:check when the repo has it, else typecheck, tests and build, else none', () => {
  assert.equal(buildCheckCommand({ 'build:check': 'x', build: 'y' }), 'npm run build:check');
  assert.equal(buildCheckCommand({ build: 'vite build', test: 't', typecheck: 'tsc' }), 'npm run typecheck && npm test && npm run build');
  assert.equal(buildCheckCommand({ build: 'vite build' }), 'npm run build');
  assert.equal(buildCheckCommand({ dev: 'vite' }), null);
});

test('vercel.json keeps its other settings; already set or invalid is left alone', () => {
  const out = withBuildCheck('{"framework":"vite","buildCommand":"vite build"}', 'npm run build:check')!;
  assert.deepEqual(JSON.parse(out), { framework: 'vite', buildCommand: 'npm run build:check' });
  assert.equal(withBuildCheck(out, 'npm run build:check'), null);
  assert.equal(withBuildCheck('not json', 'x'), null);
});

test('the task shows the Vercel deployment as its checks, with a failure in plain words', () => {
  assert.deepEqual(vercelChecks({ state: 'building', url: null, inspectUrl: null }), { checks: 'running', detail: null });
  assert.deepEqual(vercelChecks({ state: 'ready', url: 'https://x.vercel.app', inspectUrl: null }), { checks: 'passed', detail: null });
  const f = vercelChecks({ state: 'failed', url: null, inspectUrl: 'https://vercel.com/x/y' })!;
  assert.equal(f.checks, 'failed');
  assert.match(f.detail!, /checks failed in the Vercel build \(typecheck, tests or build\)/);
  assert.match(f.detail!, /https:\/\/vercel\.com\/x\/y/);
  assert.equal(vercelChecks(null), null);
  assert.match(approveChecksDetail('https://github.com/a/b/pull/3'), /Approve and run workflows.*pull\/3/);
});

// A scripted GitHub repo: files on main, plus recording of writes.
function repoMock(files: Record<string, string>) {
  const writes: { method: string; path: string; body: any }[] = [];
  const json = (st: number, b: unknown) => new Response(JSON.stringify(b), { status: st });
  const http: Fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== 'GET') writes.push({ method, path: u.pathname, body });
    const m = /\/contents\/(.+)$/.exec(u.pathname);
    if (m && (method === 'GET')) {
      const f = files[decodeURIComponent(m[1]!)];
      return f === undefined || u.searchParams.get('ref') !== 'main' ? json(404, {}) : json(200, { content: Buffer.from(f).toString('base64'), sha: 'sha-1' });
    }
    if (m && method === 'PUT') return json(201, {});
    if (m && method === 'DELETE') return json(200, {});
    if (u.pathname.endsWith('/git/ref/heads/main')) return json(200, { object: { sha: 'abc' } });
    if (u.pathname.endsWith('/git/refs')) return json(201, {});
    if (u.pathname.endsWith('/pulls')) return json(201, { html_url: 'https://github.com/acme/shop/pull/5' });
    return json(404, {});
  };
  return { http, writes };
}

test('onboarding opens a PR that sets the Vercel build command; it never adds a vercel.json uninvited', async () => {
  const m = repoMock({ 'vercel.json': '{"framework":"vite"}', 'package.json': JSON.stringify({ scripts: { build: 'vite build', test: 't', typecheck: 'tsc' } }) });
  const out = await setupBuildChecks(app(m.http), 'tok', repo);
  assert.equal(out.prUrl, 'https://github.com/acme/shop/pull/5');
  const put = m.writes.find((w) => w.method === 'PUT')!;
  assert.deepEqual(JSON.parse(Buffer.from(put.body.content, 'base64').toString()), { framework: 'vite', buildCommand: 'npm run typecheck && npm test && npm run build' });
  const none = repoMock({ 'package.json': '{}' });
  const skipped = await setupBuildChecks(app(none.http), 'tok', repo);
  assert.equal(skipped.prUrl, null);
  assert.match(skipped.note, /no vercel\.json/);
  assert.deepEqual(none.writes, []);
});

test('the Actions tests switch writes the workflow by PR and removes it by PR, cleanly', async () => {
  const on = repoMock({});
  assert.equal(await setActionsChecks(app(on.http), 'tok', repo, true), 'https://github.com/acme/shop/pull/5');
  const put = on.writes.find((w) => w.method === 'PUT')!;
  assert.ok(put.path.endsWith(ACTIONS_CHECKS_FILE));
  assert.equal(Buffer.from(put.body.content, 'base64').toString(), checksWorkflow());
  assert.notEqual(put.body.branch, 'main', 'never a push to the default branch');

  const off = repoMock({ [ACTIONS_CHECKS_FILE]: checksWorkflow() });
  assert.equal(await setActionsChecks(app(off.http), 'tok', repo, false), 'https://github.com/acme/shop/pull/5');
  const del = off.writes.find((w) => w.method === 'DELETE')!;
  assert.ok(del.path.endsWith(ACTIONS_CHECKS_FILE));
  assert.equal(del.body.sha, 'sha-1');
  assert.notEqual(del.body.branch, 'main');

  const absent = repoMock({});
  assert.equal(await setActionsChecks(app(absent.http), 'tok', repo, false), null);
  assert.deepEqual(absent.writes, []);
});
