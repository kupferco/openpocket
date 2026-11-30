#!/usr/bin/env node
// Signup smoke test for a hosted OpenPocket (OP #503). Only what works without logging in.
// Usage: node scripts/e2e-signup.mjs https://<hosted-app>
const base = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^https?:\/\//.test(base)) { console.error('Usage: node scripts/e2e-signup.mjs https://<hosted-app>'); process.exit(2); }

const get = (path, init = {}) => fetch(base + path, { redirect: 'manual', ...init });
const checks = [
  ['health', async () => { const r = await get('/healthz'); return r.status === 200 && (await r.json()).ok === true; }],
  ['signed-out root goes to the landing page', async () => { const r = await get('/'); return r.status === 302 && !!r.headers.get('location'); }],
  ['sign-in screen stays at /?login=1', async () => (await get('/?login=1')).status === 200],
  ['/signup', async () => { const r = await get('/signup'); return r.status === 200 && /github/i.test(await r.text()); }],
  ['/terms', async () => (await get('/terms')).status === 200],
  ['/privacy', async () => (await get('/privacy')).status === 200],
  ['first-run state readable signed out', async () => { const r = await get('/api/firstrun'); return r.status === 200 && typeof (await r.json()) === 'object'; }],
  ['OAuth metadata', async () => { const r = await get('/.well-known/oauth-authorization-server'); return r.status === 200 && !!(await r.json()).authorization_endpoint; }],
  ['GitHub sign-in starts', async () => { const r = await get('/account/signin'); return (r.status === 200 || r.status === 302) && !/not configured/i.test(r.status === 200 ? await r.text() : ''); }],
  ['webhook refuses an unsigned body', async () => (await get('/hooks/github', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401],
  ['guides are public', async () => (await get('/guides')).status === 200],
];

let failed = 0;
for (const [name, fn] of checks) {
  let ok = false, why = '';
  try { ok = await fn(); } catch (e) { why = ` (${e.message})`; }
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${why}`);
  if (!ok) failed++;
}
console.log(`\n${checks.length - failed}/${checks.length} passed. Now do the manual part: docs/e2e-signup-checklist.md`);
process.exit(failed ? 1 : 0);
