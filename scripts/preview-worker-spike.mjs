#!/usr/bin/env node
// Spike checks for the deployed preview Worker (OP #798, plan #781 step 3): a same-zone tunnel name as target, a WebSocket, and several
// Set-Cookie headers. Usage: PREVIEW_COOKIE='op_preview=...' node scripts/preview-worker-spike.mjs https://t12--op.<domain>
// Open the version once in a browser to get the cookie (copy it from the dev tools). Each line prints PASS or FAIL and why.
const base = process.argv[2];
const cookie = process.env.PREVIEW_COOKIE ?? '';
if (!base || !cookie.startsWith('op_preview=')) { console.error('Usage: PREVIEW_COOKIE=op_preview=... node scripts/preview-worker-spike.mjs https://t<n>--<code>.<domain>'); process.exit(2); }
const out = (ok, what, why = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${why ? `: ${why}` : ''}`); if (!ok) process.exitCode = 1; };

// 1. Reaches the target (a machine's tunnel name in the same zone, or a cloud origin) and answers with the safety headers.
const r = await fetch(base, { headers: { Cookie: cookie }, redirect: 'manual' });
out(r.status < 500, 'target answers through the Worker', `status ${r.status}`);
out(/noindex/.test(r.headers.get('x-robots-tag') ?? ''), 'noindex header');
out(/frame-ancestors/.test(r.headers.get('content-security-policy') ?? ''), 'frame-ancestors header');
out(r.headers.get('x-frame-options') === null, 'the app\'s X-Frame-Options is dropped');

// 2. Several Set-Cookie headers survive (needs the app to set two on /; otherwise only counts them).
const cookies = r.headers.getSetCookie();
console.log(`INFO  ${cookies.length} Set-Cookie header(s): ${cookies.map((c) => c.split('=')[0]).join(', ') || 'none'}`);
const host = new URL(base).hostname;
out(cookies.every((c) => { const d = /;\s*Domain=([^;]*)/i.exec(c); return !d || d[1] === host; }), 'cookie Domain rewritten to the version host', cookies.find((c) => /Domain=/i.test(c)) ?? 'no Domain set');

// 3. A WebSocket upgrade passes (hot reload). Any path the app upgrades works; set WS_PATH, default /.
const ws = await fetch(base + (process.env.WS_PATH ?? '/'), { headers: { Cookie: cookie, Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } }).catch((e) => ({ status: 0, error: e }));
out(ws.status === 101 || ws.status === 400 || ws.status === 426, 'a WebSocket request is routed, not blocked by the gate', `status ${ws.status} (101 = upgraded, 400/426 = app refused this path)`);
