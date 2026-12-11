import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { cleanProjectCode, isReservedCode, RESERVED_PROJECT_CODES } from './orgrules.js';
import { suggestCode, checkProjectInput } from './firstrun.js';
import { dnsNames, ingressFor, parseHost, projectLabel, PREVIEW_COOKIE } from './previewaddress.js';
import { advertisedUrl, planPublicUrl } from './publicurl.js';
import { SESSION_COOKIE } from './routes/githubauth.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const sources = readdirSync(HERE, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

test('reserved project codes: the app host and service names can never be a code (OP #726)', () => {
  for (const c of ['app', 'APP', 'www', 'api', 'mail', 'Admin']) {
    assert.ok(isReservedCode(c), c);
    assert.throws(() => cleanProjectCode(c), /kept for OpenPocket/);
  }
  assert.equal(cleanProjectCode('op'), 'OP');
  assert.equal(cleanProjectCode('app2'), 'APP2');
  for (const c of RESERVED_PROJECT_CODES) assert.equal(c, c.toLowerCase());
});

test('suggested codes and the first-run form respect the reserved list', () => {
  assert.equal(suggestCode('Application'), 'APP1');
  assert.equal(suggestCode('Bakery'), 'BAK');
  const r = checkProjectInput({ mode: 'new', name: 'Application', type: 'website', types: ['website'], slug: 'application', code: 'APP' });
  assert.ok('error' in r && /kept for OpenPocket/.test(r.error));
});

test('an existing project with a reserved code never gets the app address as its preview label', () => {
  assert.equal(projectLabel('APP', 7), 'app-7');
  assert.equal(projectLabel('www', 9), 'www-9');
  assert.equal(projectLabel('OP', 3), 'op');
  assert.equal(projectLabel('', 4), 'p4');
});

test('preview hosts are unaffected by the app address on the same domain', () => {
  const d = 'openpocket.cloud';
  assert.equal(parseHost('op.openpocket.cloud', d)?.kind, 'switcher');
  assert.deepEqual(parseHost('t12--op.openpocket.cloud', d), { kind: 'version', label: 'op', number: 12 });
  assert.equal(parseHost('f3--op.openpocket.cloud', d)?.kind, 'version');
  // The app's own host is routed to the app by the DNS record and Cloud Run; the preview names never include it.
  const names = dnsNames({ domain: d, projects: [{ label: projectLabel('APP', 7), versions: [1] }, { label: 'op', versions: [2] }] });
  assert.ok(!names.includes('app.openpocket.cloud'));
  assert.ok(names.includes('op.openpocket.cloud') && names.includes('t2--op.openpocket.cloud'));
  assert.ok(ingressFor(d, 47821).every((i) => i.hostname !== 'app.openpocket.cloud'));
});

test('cookies: the session is host-only, the preview cookie is never read by the app', () => {
  // No cookie the app sets names a Domain, so none reaches a preview host and the preview cookie (domain-wide) never carries a session.
  // The preview gate is previewaddress.ts (names, token), previewroute.ts (rules) and previewworker.ts (the Worker, OP #798): none of them runs in the app's request path.
  const gate = new Set(['previewaddress.ts', 'previewroute.ts', 'previewworker.ts']);
  for (const f of sources) {
    const t = readFileSync(join(HERE, f), 'utf8');
    if (!gate.has(f)) assert.ok(!/;\s*Domain=/i.test(t), `${f} sets a Domain cookie`);
    if (!gate.has(f)) assert.ok(!/op_preview/.test(t), `${f} names the preview cookie`);
  }
  assert.notEqual(SESSION_COOKIE, PREVIEW_COOKIE);
});

test('public address change: first start remembers, a new address re-syncs every project, a half-done move keeps its progress', () => {
  assert.deepEqual(planPublicUrl(null, 'https://app.openpocket.cloud/', [1, 2]), { action: 'remember', url: 'https://app.openpocket.cloud' });
  assert.deepEqual(planPublicUrl({ url: 'https://app.openpocket.cloud' }, 'https://App.openpocket.cloud/', [1]), { action: 'none' });
  assert.deepEqual(planPublicUrl({ url: 'https://x-1.a.run.app' }, 'https://app.openpocket.cloud', [1, 2]), { action: 'resync', from: 'https://x-1.a.run.app', to: 'https://app.openpocket.cloud', done: [] });
  assert.deepEqual(
    planPublicUrl({ url: 'https://x-1.a.run.app', target: 'https://app.openpocket.cloud', done: [1, 9] }, 'https://app.openpocket.cloud', [1, 2]),
    { action: 'resync', from: 'https://x-1.a.run.app', to: 'https://app.openpocket.cloud', done: [1] },
  );
  assert.deepEqual(planPublicUrl({ url: 'a', target: 'https://other.example', done: [1] }, 'https://app.openpocket.cloud', [1]), { action: 'resync', from: 'a', to: 'https://app.openpocket.cloud', done: [] });
  assert.deepEqual(planPublicUrl(null, '', [1]), { action: 'none' });
});

test('machine agents are told the new address only by a production instance on https', () => {
  assert.equal(advertisedUrl('https://app.openpocket.cloud/', 'production', false), 'https://app.openpocket.cloud');
  assert.equal(advertisedUrl('https://app.openpocket.cloud', 'staging', false), undefined);
  assert.equal(advertisedUrl('https://app.openpocket.cloud', 'production', true), undefined);
  assert.equal(advertisedUrl('http://localhost:8080', 'production', false), undefined);
  assert.equal(advertisedUrl('', 'production', false), undefined);
});
