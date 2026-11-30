import test from 'node:test';
import assert from 'node:assert/strict';
import { dnsNames, fixedHost, ingressFor, parseHost, previewHeaders, projectLabel, safePath, signPreviewToken, switcherUrl, verifyPreviewToken, versionHost } from './previewaddress.js';

test('OP #552 names: a fixed address per project, one origin per version, and back again', () => {
  assert.equal(fixedHost('vib', 'Preview.Example.com'), 'vib.preview.example.com');
  assert.equal(versionHost('vib', 475, 'preview.example.com'), 't475--vib.preview.example.com');
  assert.deepEqual(parseHost('vib.preview.example.com', 'preview.example.com'), { kind: 'switcher', label: 'vib' });
  assert.deepEqual(parseHost('T475--vib.preview.example.com:443', 'preview.example.com'), { kind: 'version', label: 'vib', number: 475 });
  assert.deepEqual(parseHost('t1--my-app.preview.example.com', 'preview.example.com'), { kind: 'version', label: 'my-app', number: 1 });
  // another domain, the bare domain, deeper names and junk are nobody's address
  for (const h of ['evil.com', 'preview.example.com', 'a.b.preview.example.com', 'vib.preview.example.com.evil.com', '--x.preview.example.com', undefined]) assert.equal(parseHost(h as string, 'preview.example.com'), null);
});

test('OP #552 project label: made from the code, unique across orgs, never empty', () => {
  assert.equal(projectLabel('VIB', 3), 'vib');
  assert.equal(projectLabel('My App!', 3), 'my-app');
  assert.equal(projectLabel('vib', 7, ['vib', 'VIB']), 'vib-7');
  assert.equal(projectLabel('vib', 7, ['vib', 'abc']), 'vib');
  assert.equal(projectLabel(null, 9), 'p9');
  assert.equal(projectLabel('---', 9), 'p9');
});

test('OP #552 the link carries task and path in the query, never v, and only same-site paths', () => {
  const u = new URL(switcherUrl({ label: 'vib', domain: 'p.example.com', taskNumber: 475, path: '/settings?x=1', token: 'tok' }));
  assert.equal(u.host, 'vib.p.example.com');
  assert.equal(u.searchParams.get('task'), '475');
  assert.equal(u.searchParams.get('path'), '/settings?x=1');
  assert.equal(u.searchParams.get('op_token'), 'tok');
  assert.equal(u.searchParams.has('v'), false);
  assert.equal(safePath('//evil.com'), null);
  assert.equal(safePath('https://evil.com'), null);
  assert.equal(new URL(switcherUrl({ label: 'vib', domain: 'p.example.com', path: '//evil.com' })).searchParams.has('path'), false);
});

test('OP #552 sign-in token: bound to machine, project and user; expires; tamper-proof', () => {
  const key = 'k'.repeat(64);
  const c = { k: 'pv' as const, m: 2, p: 5, u: 9, exp: Date.now() + 60_000 };
  assert.deepEqual(verifyPreviewToken(key, signPreviewToken(key, c)), c);
  assert.equal(verifyPreviewToken('other', signPreviewToken(key, c)), null);
  assert.equal(verifyPreviewToken(key, signPreviewToken(key, { ...c, exp: Date.now() - 1 })), null);
  // a #513 live preview token is not a sign-in token
  assert.equal(verifyPreviewToken(key, signPreviewToken(key, { m: 2, t: 5, exp: Date.now() + 1000 } as never)), null);
  assert.equal(verifyPreviewToken(key, 'junk'), null);
});

test('OP #552 headers: noindex always, framing only by the switcher and OpenPocket', () => {
  const h = previewHeaders({ switcherHost: 'vib.p.example.com', openpocketUrl: 'https://op.example.run.app/some/path' });
  assert.equal(h['X-Robots-Tag'], 'noindex, nofollow');
  assert.equal(h['Content-Security-Policy'], 'frame-ancestors https://vib.p.example.com https://op.example.run.app');
});

test('OP #552 Cloudflare: one wildcard ingress for the domain, a DNS name per address, sorted and unique', () => {
  assert.deepEqual(ingressFor('p.example.com', 47821), [{ hostname: '*.p.example.com', service: 'http://localhost:47821' }, { service: 'http_status:404' }]);
  assert.deepEqual(dnsNames({ domain: 'p.example.com', projects: [{ label: 'vib', versions: [475, 475, 12] }, { label: 'app', versions: [] }] }),
    ['app.p.example.com', 't12--vib.p.example.com', 't475--vib.p.example.com', 'vib.p.example.com']);
});
