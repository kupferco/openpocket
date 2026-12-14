#!/usr/bin/env node
// Deploys the preview Worker once and makes the wildcard DNS record (OP #798, plan #781 step 3). Run it by hand, from a machine that
// has CLOUDFLARE_API_TOKEN (Workers Scripts: Edit, Workers Routes: Edit, DNS: Edit), CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_ZONE_ID,
// TUNNEL_DOMAIN, ENCRYPTION_KEY (the app's) and APP_URL (the app's public address, https://app.<domain>).
// Safe to run again: the record is looked up first and the Worker is uploaded as it is. It only prints the names, never the secrets.
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';

const need = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_ZONE_ID', 'TUNNEL_DOMAIN', 'ENCRYPTION_KEY', 'APP_URL'];
const missing = need.filter((k) => !process.env[k]);
if (missing.length) { console.error(`Missing: ${missing.join(', ')}`); process.exit(1); }
const env = process.env;
const domain = env.TUNNEL_DOMAIN.replace(/^\./, '').toLowerCase();
// The same derivations as previewroute.ts (previewSigningKey / routeSecret); the Worker holds these two, never the master key.
const derive = (label) => createHmac('sha256', env.ENCRYPTION_KEY).update(label).digest('base64url');
const api = async (path, init = {}) => {
  const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, { ...init, headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  const j = await r.json();
  if (!j.success) throw new Error(`${path}: ${JSON.stringify(j.errors)}`);
  return j.result;
};

// 1. The wildcard record, proxied, pointing at nothing real (the Worker answers before any origin is asked).
const name = `*.${domain}`;
const found = await api(`/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records?name=${encodeURIComponent(name)}`);
if (found.length) console.log(`DNS: ${name} already exists (${found[0].type}, proxied=${found[0].proxied}).`);
else {
  await api(`/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records`, { method: 'POST', body: JSON.stringify({ type: 'AAAA', name, content: '100::', proxied: true, comment: 'OpenPocket preview Worker (OP #798)' }) });
  console.log(`DNS: created ${name} (proxied).`);
}

// 2. The Worker on the wildcard route.
const run = (args, input) => {
  const r = spawnSync('npx', ['--yes', 'wrangler@4', ...args], { cwd: new URL('../workers/preview/', import.meta.url), env, input, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run(['deploy', '--var', `APP_URL:${env.APP_URL}`, '--var', `DOMAIN:${domain}`, '--route', `*.${domain}/*`]);
// 3. Its two secrets.
run(['secret', 'put', 'SIGNING_KEY'], derive('openpocket:preview-token:v1'));
run(['secret', 'put', 'ROUTE_SECRET'], derive('openpocket:preview-route:v1'));
console.log(`Done. Check: node scripts/preview-worker-spike.mjs https://<some version>.${domain}`);
