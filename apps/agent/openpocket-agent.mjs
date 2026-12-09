#!/usr/bin/env node
// OpenPocket machine agent (OP #513, plan #480 parts 2/3). ONE file, no dependencies, Node 22+.
// The same agent serves OpenPocket cloud and a self-hosted one: only --url differs.
//
//   node openpocket-agent.mjs pair --url https://your.openpocket --code ABCDE-12345   one time: pair and start by itself
//   node openpocket-agent.mjs run                                                     the loop (the autostart service runs this)
//   node openpocket-agent.mjs status                                                  what it knows and what runs now
//   node openpocket-agent.mjs logs [job] [--task n] [--follow]                        a run's log (the newest run without a job id)
//
// Each run's log is a plain file, ~/.openpocket/runs/<job>/run.log, and is streamed live to OpenPocket (the task's "Live log").
//
// Everything else (capacity, projects, login, app/browser) is set on the Machines page and arrives in the heartbeat.
// The agent only connects OUT to OpenPocket (/runner/*); nothing listens except a proxy on 127.0.0.1 for the live preview.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual, generateKeyPairSync, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, createDecipheriv, verify as cryptoVerify } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync, copyFileSync, realpathSync, appendFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { homedir, platform, arch, uptime, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
export const VERSION = '1.12.1';
// The shared mirror's config file is locked by another git command.
export const isConfigLockError = (err) => /config\.lock|unable to write upstream branch configuration|could not lock config file/i.test(String(err?.stderr || err?.message || err || ''));
// Two fetches of one mirror at once (two tasks of a project, the preview host) can race on a ref:
// "cannot lock ref ... is at X but expected Y". The ref has moved on; asking again succeeds.
export const isRefLockError = (err) => /cannot lock ref|unable to update local ref|couldn't lock ref|Unable to create '.*\.lock'/i.test(String(err?.stderr || err?.message || err || ''));
export const PROXY_PORT = 47821;
export const HOME = process.env.OPENPOCKET_HOME || join(homedir(), '.openpocket');
const CONFIG = join(HOME, 'config.json');
const SETTINGS = join(HOME, 'settings.json');
export const RUNS = join(HOME, 'runs');
// OP #693 B: is the local head ahead of the branch on GitHub? No remote branch yet: ahead unless nothing changed since the run started.
export const aheadOf = (head, remoteHead, startHead = null) => (remoteHead ? head !== remoteHead : head !== startHead);
// The runs going on now, for `status` and `logs` in another window (the agent itself runs under the service).
export const CURRENT = join(RUNS, 'current.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sha = (s) => createHash('sha256').update(s).digest('hex');

// ---- live preview tokens (same format as apps/api/src/livepreview.ts) ------------------------------------------------
const mac = (key, body) => createHmac('sha256', key).update(body).digest('base64url');
export function signToken(key, claims) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${mac(key, body)}`;
}
export function verifyToken(key, token, now = Date.now()) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(key, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return typeof c.m === 'number' && typeof c.t === 'number' && typeof c.exp === 'number' && c.exp > now ? c : null;
  } catch { return null; }
}

// ---- fixed preview addresses (OP #552, plan #475 phase 3; same rules as apps/api/src/previewaddress.ts) ------------------------
export const PREVIEW_COOKIE = 'op_preview';
export const PREVIEW_COOKIE_S = 8 * 3600;
export function verifyPreviewToken(key, token, now = Date.now()) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(key, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return c.k === 'pv' && [c.m, c.p, c.u, c.exp].every((n) => typeof n === 'number') && c.exp > now ? c : null;
  } catch { return null; }
}
export function signPreviewToken(key, claims) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${mac(key, body)}`;
}
const domainOf = (d) => String(d || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
// OP #557: a feature's version has a number above FEATURE_BASE and its own prefix `f<n>`.
export const FEATURE_BASE = 100_000_000;
export const versionHost = (label, number, domain) => `${number > FEATURE_BASE ? `f${number - FEATURE_BASE}` : `t${number}`}--${label}.${domainOf(domain)}`;
// Which address a request is for: the project's switcher (`<label>.<domain>`) or one version (`t<n>--<label>.<domain>`).
export function parseHost(hostHeader, domain) {
  const d = domainOf(domain);
  const host = String(hostHeader || '').toLowerCase().replace(/:\d+$/, '');
  if (!d || !host.endsWith(`.${d}`)) return null;
  const first = host.slice(0, -(d.length + 1));
  const v = /^t(\d{1,9})--([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(first);
  if (v) return { kind: 'version', label: v[2], number: Number(v[1]) };
  const f = /^f(\d{1,8})--([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(first);
  if (f) return { kind: 'version', label: f[2], number: FEATURE_BASE + Number(f[1]) };
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(first) ? { kind: 'switcher', label: first } : null;
}
// OP #726: the address OpenPocket now answers on. The heartbeat carries `serverUrl`; the agent follows it only to another
// https address (never to http, a bare path or anything with credentials), so a moved instance keeps its machines without re-pairing.
export function followServerUrl(current, advertised) {
  if (typeof advertised !== 'string' || !advertised) return null;
  let u; try { u = new URL(advertised); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
  const next = u.origin;
  return next === String(current || '').replace(/\/$/, '') ? null : next;
}
export const safePath = (p) => (typeof p === 'string' && /^\/(?!\/)[^\s\\]*$/.test(p) ? p : null);
// noindex on everything; a version may be framed by its switcher and by OpenPocket only. The app's own frame blockers go.
export function previewHeaders(upstream, i) {
  const out = { ...upstream };
  delete out['x-frame-options'];
  const ancestors = [`https://${i.switcherHost}`, i.openpocketUrl ? new URL(i.openpocketUrl).origin : null].filter(Boolean).join(' ');
  const csp = out['content-security-policy'];
  out['content-security-policy'] = csp ? [].concat(csp, `frame-ancestors ${ancestors}`) : `frame-ancestors ${ancestors}`;
  out['x-robots-tag'] = 'noindex, nofollow';
  out['referrer-policy'] = 'no-referrer';
  return out;
}
// The cookie header without ours: the app never sees OpenPocket's sign-in.
export const stripPreviewCookie = (cookie) => (cookie || '').split(';').map((c) => c.trim()).filter((c) => c && !c.startsWith(`${PREVIEW_COOKIE}=`)).join('; ');
// What the switcher shows for each version of a project: the listed ones from OpenPocket joined with this host's slots.
export function switcherState(project, slots, domain) {
  return project.versions.map((v) => {
    const s = slots.get(v.taskId);
    const state = s?.state === 'warm' ? 'warm' : s?.state === 'starting' ? 'starting' : s?.state === 'failed' ? 'failed' : 'cold';
    return { taskId: v.taskId, number: v.number, ref: v.ref ?? null, legacy: v.legacy ?? null, title: v.title, feature: v.number > FEATURE_BASE, state, reason: state === 'failed' ? s.reason ?? null : null, host: versionHost(project.label, v.number, domain) };
  });
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// The page at the fixed address: a slim bar with the dropdown and the picked version in an iframe. The query keeps
// `task` and `path`, so the address can be shared and the back button works. Versions are filled from /__op/state.
export function switcherHtml(i) {
  return String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(i.label)} previews</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1d21;--mut:#5b6270;--bar:#f3f4f6;--line:#d4d7dd;--bad:#a4281f;--ok:#1c6b3a}
@media(prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#eceef2;--mut:#a3aab8;--bar:#1d2026;--line:#363b45;--bad:#ff9d94;--ok:#7fd69a}}
*{box-sizing:border-box}html,body{height:100%;margin:0;background:var(--bg);color:var(--fg);font:14px/1.4 system-ui,sans-serif}
body{display:flex;flex-direction:column}
header{display:flex;gap:10px;align-items:center;padding:8px 12px;background:var(--bar);border-bottom:1px solid var(--line);flex-wrap:wrap}
header b{font-weight:600}select{min-width:0;flex:1 1 260px;max-width:520px;padding:6px 8px;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:6px}
#state{color:var(--mut)}#state.failed{color:var(--bad)}#state.warm{color:var(--ok)}
a,button{color:inherit;font:inherit}button{padding:5px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);cursor:pointer}
main{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;position:relative}
iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff}
#msg{text-align:center;padding:24px;max-width:720px;width:100%}
</style></head><body>
<header><b>${esc(i.label)}</b><select id="pick" aria-label="Version"></select><span id="state" role="status" aria-live="polite"></span><button id="retry" hidden>Try again</button><a id="tab" target="_blank" rel="noopener" hidden>Open alone</a></header>
<main><div id="msg">Loading versions…</div><iframe id="frame" title="Preview" hidden></iframe></main>
<script>
(function(){
var q=new URLSearchParams(location.search),pick=document.getElementById('pick'),frame=document.getElementById('frame'),msg=document.getElementById('msg'),st=document.getElementById('state'),retry=document.getElementById('retry'),tab=document.getElementById('tab');
var versions=[],want=q.get('task'),cur=null,asked={},shown=null,path=q.get('path')||'/';
if(!/^\/(?!\/)[^\s\\]*$/.test(path))path='/';
function nm(v){return v.feature?'Whole feature #'+(v.number-100000000):(v.ref||'#'+v.number);}
function label(v){return nm(v)+' '+v.title+' ('+(v.state==='warm'?'ready':v.state==='starting'?'starting':v.state==='failed'?'failed':'not started')+')';}
function resolveWant(){if(!want)return;var w=String(want).trim().toLowerCase();var hit=versions.filter(function(v){return (v.ref&&v.ref.toLowerCase()===w)||String(v.number)===w;})[0]||versions.filter(function(v){return v.legacy!=null&&String(v.legacy)===w;})[0];if(hit){cur=hit.number;want=null;}}
function build(){resolveWant();var keep=cur;pick.textContent='';if(!versions.length){var o=document.createElement('option');o.textContent='No versions need a preview';pick.appendChild(o);pick.disabled=true;return;}pick.disabled=false;if(cur&&!versions.some(function(v){return v.number===cur;})){var lv=versions.filter(function(v){return v.legacy===cur;})[0];if(lv)cur=lv.number;}versions.forEach(function(v){var o=document.createElement('option');o.value=v.number;o.textContent=label(v);pick.appendChild(o);});if(!cur||!versions.some(function(v){return v.number===cur;}))cur=versions[0].number;pick.value=cur;}
function show(){var v=versions.find(function(x){return x.number===cur;});if(!v){frame.hidden=true;msg.hidden=false;msg.textContent=versions.length?'Pick a version.':'No versions need a preview right now.';st.textContent='';st.className='';retry.hidden=tab.hidden=true;return;}
document.title=nm(v)+' '+v.title+' · '+'${esc(i.label)}';st.className=v.state;st.textContent=v.state==='warm'?'Ready':v.state==='starting'?'Starting…':v.state==='failed'?'Failed':'Starting…';retry.hidden=v.state!=='failed';
var url='https://'+v.host+path;
if(v.state==='warm'){msg.hidden=true;frame.hidden=false;if(shown!==v.number){shown=v.number;frame.src=url;}tab.href=url;tab.hidden=false;return;}
frame.hidden=true;tab.hidden=true;shown=null;msg.hidden=false;
if(v.state==='failed'){var parts=String(v.reason||'').split('\n'),head=parts.shift(),log=parts.join('\n').trim();msg.textContent='';var h=document.createElement('p');h.textContent=nm(v)+' did not start'+(head?': '+head:'.');msg.appendChild(h);if(log){var pre=document.createElement('pre');pre.textContent=log;pre.style.cssText='text-align:left;white-space:pre-wrap;word-break:break-word;max-height:50vh;overflow:auto;padding:8px;background:var(--bar);border:1px solid var(--line);border-radius:6px;font-size:12px';msg.appendChild(pre);var cp=document.createElement('button');cp.textContent='Copy log';cp.onclick=function(){var t=log;if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){cp.textContent='Copied';});}else{var ta=document.createElement('textarea');ta.value=t;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();cp.textContent='Copied';}};msg.appendChild(cp);}return;}
msg.textContent='Starting '+nm(v)+', about 40 seconds. This page switches when it is ready.';
if(!asked[v.number]){asked[v.number]=1;fetch('/__op/open?task='+v.number,{method:'POST'}).catch(function(){});}}
function poll(){fetch('/__op/state').then(function(r){if(r.status===401){location.reload();throw 0;}return r.json();}).then(function(j){versions=j.versions;build();show();}).catch(function(){}).then(function(){setTimeout(poll,2000);});}
pick.onchange=function(){cur=Number(pick.value);shown=null;path='/';var u=new URL(location.href);var pv=versions.filter(function(v){return v.number===cur;})[0];u.searchParams.set('task',pv&&pv.ref?pv.ref:cur);u.searchParams.delete('path');history.pushState({task:cur},'',u);show();};
retry.onclick=function(){asked[cur]=0;fetch('/__op/open?task='+cur+'&retry=1',{method:'POST'}).catch(function(){});show();};
window.onpopstate=function(){var p=new URLSearchParams(location.search);want=p.get('task');resolveWant();path=p.get('path')||'/';shown=null;if(versions.length){pick.value=cur;show();}};
poll();
})();
</script></body></html>`;
}
const startingHtml = (n) => `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><meta name="robots" content="noindex"><title>Starting</title><body style="font:16px system-ui;padding:2rem">Starting #${Number(n)}…`;

// ---- pure helpers (tested) -------------------------------------------------------------------------------------------
export const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, '__');
export const workDir = (repo, taskId, home = HOME) => join(home, 'work', safeName(repo), String(taskId));
export const gitEnv = (dir) => (dir.endsWith('.git') ? { ...process.env, GIT_DIR: dir } : process.env);
export const mirrorDir = (repo, home = HOME) => join(home, 'mirrors', `${safeName(repo)}.git`);

// ---- warm slots (OP #720, plan #710 part 1) -------------------------------------------------------------------------------
// A slot is a long-lived worktree of the project's mirror: ~/.openpocket/slots/<repo>/<n>, one marker file <n>.json beside it.
// A run takes a free slot, resets it, runs, and hands it back; dependencies are installed again only when the lockfile hash
// changes. The rules below are the same as apps/api/src/slots.ts (a test runs both on the same cases); the agent is one file,
// so it cannot import them.
export const SLOT_DEFAULTS = { perProject: 2, diskGb: 20, idleDays: 7 };
export const slotSettings = (raw) => {
  const int = (v, min, max, d) => (Number.isInteger(v) && v >= min && v <= max ? v : d);
  return { perProject: int(raw?.perProject, 1, 16, 2), diskGb: int(raw?.diskGb, 1, 2000, 20), idleDays: int(raw?.idleDays, 1, 90, 7) };
};
export const slotsRoot = (repo, home = HOME) => join(home, 'slots', safeName(repo));
export const slotDir = (repo, n, home = HOME) => join(slotsRoot(repo, home), String(n));
export const slotKey = (repo, n) => `${repo}#${n}`;

export function readSlotMarkers(repo, home = HOME) {
  const root = slotsRoot(repo, home);
  if (!existsSync(root)) return [];
  const out = [];
  for (const f of readdirSync(root)) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const m = JSON.parse(readFileSync(join(root, f), 'utf8'));
      out.push({ repo, n: Number(f.slice(0, -5)), taskId: Number.isInteger(m.taskId) ? m.taskId : null, usedAt: Number(m.usedAt) || 0, installedFor: typeof m.installedFor === 'string' ? m.installedFor : null, depsOk: m.depsOk === true, clean: m.clean === true, bytes: Number(m.bytes) || 0 });
    } catch { /* a half-written marker is a slot nobody remembers: evicted when idle */ }
  }
  return out.sort((a, b) => a.n - b.n);
}
// A slots/<safe name> folder holds markers that say the real repo name; this reads it back (the folder name is lossy).
export function unsafeRepo(folder, root) {
  try {
    for (const f of readdirSync(join(root, folder))) if (/^\d+\.json$/.test(f)) { const r = JSON.parse(readFileSync(join(root, folder, f), 'utf8')).repo; if (typeof r === 'string' && safeName(r) === folder) return r; }
  } catch { /* none */ }
  return folder;
}
export function writeSlotMarker(m, home = HOME) {
  mkdirSync(slotsRoot(m.repo, home), { recursive: true });
  const { repo, n, ...rest } = m;
  writeFileSync(join(slotsRoot(repo, home), `${n}.json`), JSON.stringify({ ...rest, repo }));
}

// Which task slot does a run take? The one its task used last, else the least recently used free one, else a new one
// (a run never waits for a slot).
export function pickTaskSlot(slots, taskId) {
  const mine = slots.find((x) => x.taskId === taskId && !x.busy);
  if (mine) return { n: mine.n, reuse: true };
  const free = slots.filter((x) => !x.busy).sort((a, b) => a.usedAt - b.usedAt || a.n - b.n)[0];
  if (free) return { n: free.n, reuse: true };
  return { n: slots.reduce((m, x) => Math.max(m, x.n), 0) + 1, reuse: false };
}

// What to remove, in order, for both kinds of slot (slots.ts chooseSlotEvictions): ended, idle, over the project's limit, then
// least recently used while the machine is over its disk budget. A busy slot is never touched.
export function chooseSlotEvictions(slots, s, now) {
  const out = [];
  const gone = new Set();
  const key = (x) => `${x.kind}:${x.project}:${x.id}`;
  const take = (x, why) => { out.push({ kind: x.kind, project: x.project, id: x.id, why }); gone.add(x); };
  const lru = (a, b) => a.usedAt - b.usedAt || key(a).localeCompare(key(b));
  const free = () => slots.filter((x) => !x.busy && !gone.has(x));
  for (const x of free().filter((y) => y.ended).sort(lru)) take(x, 'ended');
  for (const x of free().filter((y) => now - y.usedAt > s.idleDays * 86_400_000).sort(lru)) take(x, 'idle');
  for (const p of new Set(slots.map((x) => x.project))) {
    const mine = () => slots.filter((x) => x.project === p && x.kind === 'task' && !gone.has(x));
    const over = mine().length - s.perProject;
    if (over > 0) for (const x of mine().filter((y) => !y.busy).sort(lru).slice(0, over)) take(x, 'over_project_limit');
  }
  let total = slots.filter((x) => !gone.has(x)).reduce((n, x) => n + x.bytes, 0);
  const budget = s.diskGb * 1024 ** 3;
  for (const x of free().sort(lru)) { if (total <= budget) break; take(x, 'disk'); total -= x.bytes; }
  return out;
}

// `.openpocket/project.json` "warm": { install?, keyFiles?, keepPaths? } (slots.ts parseWarmDeclaration). Invalid parts are ignored.
export const AUTO_LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'];
const safeRel = (v) => {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/^\.\//, '').replace(/\/+$/, '');
  return t && t.length <= 200 && !t.startsWith('/') && !t.split('/').includes('..') && !/[\0\r\n*?[\]\\!]/.test(t) ? t : null;
};
export function parseWarmDeclaration(projectJson) {
  const w = projectJson && typeof projectJson === 'object' ? projectJson.warm : null;
  const o = w && typeof w === 'object' && !Array.isArray(w) ? w : {};
  const list = (v) => (Array.isArray(v) ? [...new Set(v.map(safeRel).filter(Boolean))].slice(0, 20) : []);
  const install = typeof o.install === 'string' && o.install.trim() && o.install.length <= 400 && !/[\0\r\n]/.test(o.install) ? o.install.trim() : null;
  return { install, keyFiles: list(o.keyFiles), keepPaths: list(o.keepPaths) };
}
export function installCommandFor(d, lockfile) {
  if (d.install) return d.install;
  if (!lockfile) return null;
  if (lockfile.endsWith('package-lock.json')) return 'npm ci --no-audit --no-fund';
  if (lockfile.endsWith('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile';
  if (lockfile.endsWith('yarn.lock')) return 'yarn install --frozen-lockfile';
  return null;
}
export const needsInstall = (installedFor, nowHash) => nowHash !== null && installedFor !== nowHash;
// The arguments of the safe clean: build output and stray files go, installed dependencies and declared paths stay.
export const cleanArgs = (d, keepNodeModules = true) => ['clean', '-fdx', ...(keepNodeModules ? ['-e', 'node_modules'] : []), ...d.keepPaths.flatMap((k) => ['-e', k])];
export function readDeclaration(dir) {
  try { return parseWarmDeclaration(JSON.parse(readFileSync(join(dir, '.openpocket', 'project.json'), 'utf8'))); } catch { return parseWarmDeclaration(null); }
}
// The hash of what decides the install: the declared key files, else the first lockfile (npm, pnpm, yarn). Null: nothing to install.
export function dependencyHash(dir, d) {
  const names = d.keyFiles.length ? d.keyFiles : [AUTO_LOCKFILES.find((f) => existsSync(join(dir, f)))].filter(Boolean);
  const present = names.filter((f) => existsSync(join(dir, f)));
  if (!present.length) return d.install ? 'declared' : null;
  return sha(present.map((f) => `${f}\0${readFileSync(join(dir, f)).toString('base64')}`).join('\n'));
}

// The command that starts a dev server on a port, from package.json scripts. Null: nothing to run.
export function devCommand(pkg, port) {
  const scripts = pkg?.scripts ?? {};
  const name = scripts.dev ? 'dev' : scripts.start ? 'start' : null;
  if (!name) return null;
  const body = String(scripts[name]);
  // Vite and Next take the port and host on the command line; everything else reads PORT and HOST.
  const extra = /\bvite\b/.test(body) ? ['--', '--port', String(port), '--host', '127.0.0.1', '--strictPort'] : /\bnext\b/.test(body) ? ['--', '-p', String(port), '-H', '127.0.0.1'] : [];
  return { cmd: 'npm', args: ['run', name, ...extra], env: { PORT: String(port), HOST: '127.0.0.1' } };
}

// OP #597: a project says how its preview starts with a file in the repo, `.openpocket/dev.sh`. It is run by bash in the
// version's folder with PORT and HOST (serve the app there), OPENPOCKET_API_PORT (a free port for a second process),
// OPENPOCKET_PREVIEW_TASK and the slot's settings. It wins over package.json scripts. Null: no such file.
export const START_SCRIPT = '.openpocket/dev.sh';
export function startScriptCommand(dir, port) {
  if (!existsSync(join(dir, START_SCRIPT))) return null;
  return { cmd: 'bash', args: [START_SCRIPT], env: { PORT: String(port), HOST: '127.0.0.1', OPENPOCKET_API_PORT: String(port + 2000) } };
}
// The command for a folder: its start script, else the package.json scripts.
export function startCommand(dir, port) {
  const script = startScriptCommand(dir, port);
  if (script) return script;
  if (!existsSync(join(dir, 'package.json'))) throw new Error(`Nothing to start: this version has no ${START_SCRIPT} (and its project's default branch has none either), and no package.json. Add ${START_SCRIPT} to the repository's default branch (see docs/guides/local-preview.md).`);
  const cmd = devCommand(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), port);
  if (!cmd) throw new Error(`Nothing to start: no ${START_SCRIPT} (this version or the default branch), and package.json has no "dev" or "start" script. Add ${START_SCRIPT} to the repository's default branch (see docs/guides/local-preview.md).`);
  return cmd;
}

// OP #666: a version older than the start script has no .openpocket/dev.sh. Use the one on the project's default branch: copied
// in at start time, kept out of git (never committed), replaced by the version's own when it has one. `readDefault` returns the
// file's text from the default branch, or null. Returns true when it copied one in.
export async function provideStartScript(dir, readDefault, excludeFile = null) {
  const file = join(dir, START_SCRIPT);
  if (existsSync(file)) return false;
  const text = await readDefault().catch(() => null);
  if (!text) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o755 });
  try { if (excludeFile) { mkdirSync(dirname(excludeFile), { recursive: true }); appendFileSync(excludeFile, `\n${START_SCRIPT}\n`); } } catch { /* the file is only untracked */ }
  return true;
}
// OP #666: a version folder that is not a working git checkout (files, no .git, or a broken one) is deleted so it is cloned again.
export async function checkoutIsValid(dir, git) {
  if (!existsSync(dir)) return false;
  try { await git(dir, ['rev-parse', '--git-dir']); await git(dir, ['rev-parse', 'HEAD']); return true; } catch { return false; }
}

// What cloudflared prints for a quick tunnel.
export const quickUrl = (text) => /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text)?.[0] ?? null;

export function cloudflaredAsset(os = platform(), cpu = arch()) {
  const a = cpu === 'arm64' ? 'arm64' : 'amd64';
  if (os === 'linux') return { name: `cloudflared-linux-${a}`, tgz: false };
  if (os === 'darwin') return { name: `cloudflared-darwin-${a}.tgz`, tgz: true };
  if (os === 'win32') return { name: `cloudflared-windows-${a}.exe`, tgz: false };
  return null;
}

// The prompt of a coding run: same words as the workflow's, with the file locations of this machine.
export function buildPrompt(job, briefFile, prFile, mergeConflict, sessionMode = null) {
  const p = job.payload;
  const sess = p.session && typeof p.session === 'object' ? p.session : null;
  // OP #721: a resumed feature session gets one line saying which task and branch this is; a fresh one gets the short seed.
  const sessionLines = !sess ? [] : sessionMode === 'resume' ? [String(sess.header ?? '')] : sessionMode === 'fresh' && sess.seed ? [String(sess.seed)] : [];
  return [
    ...sessionLines,
    `This task comes from OpenPocket. Read the brief in ${briefFile} and do it,`,
    'following CLAUDE.md, in particular its section on sessions started by OpenPocket.',
    'If the brief is a follow-up, the earlier work is already on this branch: read it with',
    `git log and git diff ${p.defaultBranch}... before changing anything.`,
    mergeConflict ? `FIRST, before anything else: the branch is in the middle of merging ${p.defaultBranch} and these files conflict: see git status. Resolve every conflict keeping both sides' behaviour, run the repo checks, and commit the merge.` : '',
    // OP #557 (fast mode): how many checks this round runs. The full run on the feature before staging or prod happens elsewhere.
    p.checks === 'none' ? 'Fast mode: run no checks this round (no typecheck, lint or tests); commit when the change is done. Full checks run later, before staging or prod.' : '',
    p.checks === 'cheap' ? 'Fast mode: run only the cheap checks: the typecheck and the linter if the repo has them, and the tests of the files you changed (not the whole suite). Skip the build. Full checks run later, before staging or prod.' : '',
    // OP #722: the project memory is read first and corrected through a final-answer line, never edited by a coding task.
    'Read .openpocket/memory.md first if it exists: it is the project\'s curated map. Do not edit it in this task.',
    'If something in it was wrong or missing for what you just did, add one line "OpenPocket-Memory: <what is wrong>" to your final answer; a memory refresh task collects them.',
    `You are already on the branch ${p.branch}. Commit your work to it. Do not push,`,
    'do not open a pull request, do not merge: OpenPocket does that after you finish.',
    `Start every commit message subject with "OpenPocket #${p.taskId}: " followed by what the commit does.`,
    `When done, write to ${prFile}: for a new task, a pull request description (what changed, how to check it, anything left open);`,
    'for a follow-up, a short note of what this round changed.',
    'If the change is to something that runs in a browser, end your final message with a line "OpenPocket-Preview-Path: /route"',
    '(path only, like /settings/billing). Leave it out when nothing has a route.',
    'If your final answer has something the person must do or know, add one line per item, "OpenPocket-Todo: <short plain sentence>".',
    'If the person has to do something outside the browser, add lines, in order, "OpenPocket-Step: <one short instruction>", with every command in `backticks`.',
    'If the task cannot work until the owner does something by hand, add "OpenPocket-Manual: <one step>" lines and "OpenPocket-Secret: <NAME>" for each missing secret.',
    '"OpenPocket-Safe: <plain sentence>" says whether merging is safe.',
  ].filter(Boolean).join('\n');
}

// Reads a stream-json line of Claude Code into what OpenPocket wants (progress events and the final result).
export function readStreamLine(line) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  if (j.type === 'assistant') {
    const uses = (j.message?.content ?? []).filter((c) => c.type === 'tool_use');
    return uses.length ? { kind: 'tools', tools: uses.map((u) => ({ tool: u.name, description: describeTool(u) })) } : null;
  }
  if (j.type === 'result') return { kind: 'result', sessionId: typeof j.session_id === 'string' ? j.session_id : null, ok: j.subtype === 'success' && !j.is_error, text: String(j.result ?? ''), usage: j.usage ?? null, cost: j.total_cost_usd ?? null, turns: j.num_turns ?? null, durationMs: j.duration_ms ?? null, apiMs: j.duration_api_ms ?? null, model: mainModel(j.modelUsage) };
  return null;
}
// OP #721: what the context of a session weighs after a turn: the input the model saw, cached or not. The last turn's number is the size.
export function contextTokensOf(line) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const u = j?.type === 'assistant' ? j.message?.usage : null;
  if (!u) return null;
  const n = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
  return n > 0 ? n : null;
}
// The CLI's session id is on its first (init) line and on the result.
export function sessionIdOf(line) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  return typeof j?.session_id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(j.session_id) ? j.session_id : null;
}
// What to do with the feature's session in this job (decided by OpenPocket, obeyed here): resume, compact first, or start fresh.
export function sessionMode(payload) {
  const s = payload?.session;
  if (!s || typeof s !== 'object') return { mode: 'none', id: null };
  const id = typeof s.id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(s.id) ? s.id : null;
  if ((s.mode === 'resume' || s.mode === 'compact') && id) return { mode: s.mode, id };
  return { mode: 'fresh', id: null };
}
// The run log's text for one stream-json line of Claude Code: what it says, the commands it runs and what they print.
export function logLines(line, outputChars = 4000) {
  let j;
  try { j = JSON.parse(line); } catch { return String(line).trim() ? [String(line)] : []; }
  const out = [];
  const clip = (t, n) => { const x = String(t ?? ''); return x.length > n ? `${x.slice(0, n)}\n… (${x.length - n} more characters)` : x; };
  if (j.type === 'system' && j.subtype === 'init') out.push(`Claude Code session started${j.model ? ` (${j.model})` : ''}`);
  if (j.type === 'assistant') {
    for (const c of j.message?.content ?? []) {
      if (c.type === 'text' && c.text?.trim()) out.push(`claude: ${c.text.trim()}`);
      if (c.type === 'tool_use') out.push(c.name === 'Bash' ? `$ ${describeTool(c)}` : `> ${c.name} ${describeTool(c)}`.trimEnd());
    }
  }
  if (j.type === 'user') {
    for (const c of Array.isArray(j.message?.content) ? j.message.content : []) {
      if (c.type !== 'tool_result') continue;
      const text = Array.isArray(c.content) ? c.content.map((x) => (x.type === 'text' ? x.text : '')).join('\n') : String(c.content ?? '');
      if (c.is_error) out.push(`FAILED: ${clip(text, outputChars).trim() || 'the step failed'}`);
      else if (text.trim()) out.push(clip(text, outputChars).replace(/^/gm, '  ').trimEnd());
    }
  }
  if (j.type === 'result') {
    const ok = j.subtype === 'success' && !j.is_error;
    out.push(`${ok ? 'Claude Code session finished' : `ERROR: the Claude Code session ended with ${j.subtype ?? 'an error'}`}${j.num_turns ? `, ${j.num_turns} turns` : ''}${j.duration_ms ? `, ${Math.round(j.duration_ms / 60000)} min` : ''}`);
  }
  return out;
}

// Grok rounds (OP #535) run through the opencode CLI: `opencode run --format json` prints one JSON event per line.
// Reads one line into progress events, the final text, tokens and cost, and errors. Unknown lines are ignored.
export function readOpencodeLine(line) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const part = j.part ?? {};
  if (j.type === 'tool_use') return { kind: 'tools', tools: [{ tool: String(part.tool ?? ''), description: describeTool({ input: part.state?.input ?? {} }) }], failed: part.state?.status === 'error', output: String(part.state?.output ?? part.state?.error ?? '') };
  if (j.type === 'text' && String(part.text ?? '').trim()) return { kind: 'text', text: String(part.text) };
  if (j.type === 'step_finish') {
    const t = part.tokens ?? {};
    return { kind: 'step', cost: typeof part.cost === 'number' ? part.cost : 0, input: t.input ?? 0, output: (t.output ?? 0) + (t.reasoning ?? 0), cacheRead: t.cache?.read ?? 0, cacheWrite: t.cache?.write ?? 0 };
  }
  if (j.type === 'error') return { kind: 'error', text: String(j.error?.data?.message ?? j.error?.message ?? j.error?.name ?? JSON.stringify(j.error ?? {})) };
  return null;
}

// Adds one opencode event to a Grok session's running total (pure, for the tests).
export function addOpencodeEvent(acc, ev) {
  if (!ev) return acc;
  if (ev.kind === 'text') acc.text = ev.text;
  if (ev.kind === 'error') acc.error = ev.text;
  if (ev.kind === 'step') {
    acc.turns += 1; acc.cost += ev.cost; acc.usage.input_tokens += ev.input; acc.usage.output_tokens += ev.output;
    acc.usage.cache_read_input_tokens += ev.cacheRead; acc.usage.cache_creation_input_tokens += ev.cacheWrite;
  }
  return acc;
}
export const emptyGrokRun = () => ({ text: '', error: '', turns: 0, cost: 0, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });

function describeTool(u) {
  const i = u.input ?? {};
  return String(i.command ?? i.file_path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? '').slice(0, 300);
}

// ---- config ----------------------------------------------------------------------------------------------------------
const loadConfig = () => (existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8')) : null);
function saveConfig(c) { mkdirSync(HOME, { recursive: true }); writeFileSync(CONFIG, JSON.stringify(c, null, 2)); try { chmodSync(CONFIG, 0o600); } catch { /* windows */ } }

// ---- talking to OpenPocket -------------------------------------------------------------------------------------------
// After a sleep the TCP connection is dead and fetch can hang for minutes: every call is time-bounded (the /next long poll lasts 25 s).
export const CALL_TIMEOUT_MS = 30_000;
export const POLL_TIMEOUT_MS = 35_000;
export const callTimeout = (path) => (path === '/next' ? POLL_TIMEOUT_MS : CALL_TIMEOUT_MS);
export const withTimeout = (signal, ms) => { const t = AbortSignal.timeout(ms); return signal ? AbortSignal.any([signal, t]) : t; };
class Api {
  constructor(url, credential) { this.url = url.replace(/\/$/, ''); this.credential = credential; }
  async call(path, { method = 'GET', body, signal, text } = {}) {
    const res = await fetch(`${this.url}/runner${path}`, { method, signal: withTimeout(signal, callTimeout(path)), headers: { ...(this.credential ? { Authorization: `Bearer ${this.credential}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 204) return null;
    if (!res.ok) { const e = new Error(`${method} ${path}: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`); e.status = res.status; throw e; }
    return text ? res.text() : res.json();
  }
}

// ---- pair ------------------------------------------------------------------------------------------------------------
async function pair(args) {
  const url = args.url, code = args.code;
  if (!url || !code) throw new Error('Usage: pair --url <OpenPocket URL> --code <pairing code>');
  const api = new Api(url);
  const out = await api.call('/register', { method: 'POST', body: { code } });
  saveConfig({ url: api.url, credential: out.credential, machineId: out.machineId, name: out.name });
  log(`Paired as "${out.name}". Credential saved in ${CONFIG}.`);
  // Under npx the file lives in a temporary cache: keep a stable copy for autostart.
  try { mkdirSync(HOME, { recursive: true }); const dest = join(HOME, 'agent.mjs'); if (process.argv[1] !== dest) copyFileSync(process.argv[1], dest); process.argv[1] = dest; } catch (err) { log('could not keep a copy of the agent:', err.message); }
  const started = installAutostart();
  if (!started) {
    log('Could not set up autostart on this system; starting the agent now. Keep this window open or run: node ' + process.argv[1] + ' run');
    await run();
  } else log('The agent starts by itself at boot (Linux) or login (macOS), restarts if it crashes, and is running now. Everything else is set on the Machines page.');
}

// macOS only, needs root: run as a LaunchDaemon so the agent starts at boot even when nobody logs in (FileVault, no automatic login).
// Run it as: sudo node ~/.openpocket/agent.mjs install-service --daemon
function installDaemon() {
  if (platform() !== 'darwin') throw new Error('--daemon is for macOS. On Linux the agent already starts at boot (systemd with linger).');
  if (process.getuid?.() !== 0 || !process.env.SUDO_USER) throw new Error('Run it with sudo from your own account: sudo node ' + process.argv[1] + ' install-service --daemon');
  const user = process.env.SUDO_USER, home = `/Users/${user}`, oh = join(home, '.openpocket');
  const file = join(oh, 'agent.mjs'), plist = '/Library/LaunchDaemons/com.openpocket.agent.plist';
  if (!existsSync(file)) throw new Error(`${file} not found: pair the agent first.`);
  writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>com.openpocket.agent</string>\n<key>UserName</key><string>${user}</string>\n<key>ProgramArguments</key><array><string>${process.execPath}</string><string>${file}</string><string>run</string></array>\n<key>EnvironmentVariables</key><dict><key>HOME</key><string>${home}</string><key>OPENPOCKET_HOME</key><string>${oh}</string><key>PATH</key><string>${process.env.PATH}</string><key>OPENPOCKET_SERVICE</key><string>launchdaemon</string></dict>\n<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>\n<key>StandardOutPath</key><string>${join(oh, 'agent.log')}</string><key>StandardErrorPath</key><string>${join(oh, 'agent.log')}</string>\n</dict></plist>\n`);
  execFileSync('chown', ['root:wheel', plist]); execFileSync('chmod', ['644', plist]);
  const agentPlist = join(home, 'Library', 'LaunchAgents', 'com.openpocket.agent.plist');
  try { execFileSync('launchctl', ['bootout', `gui/${execFileSync('id', ['-u', user]).toString().trim()}/com.openpocket.agent`], { stdio: 'ignore' }); } catch { /* not loaded */ }
  rmSync(agentPlist, { force: true });
  try { execFileSync('launchctl', ['bootout', 'system/com.openpocket.agent'], { stdio: 'ignore' }); } catch { /* not loaded */ }
  execFileSync('launchctl', ['bootstrap', 'system', plist]);
  log('Installed as a LaunchDaemon: the agent now starts at boot, before anyone logs in, and restarts if it crashes.');
}

// Starts at login with the system's own service manager: systemd user unit on Linux, launchd on macOS.
function installAutostart() {
  const node = process.execPath, file = process.argv[1];
  try {
    if (platform() === 'linux') {
      const dir = join(homedir(), '.config', 'systemd', 'user');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'openpocket-agent.service'), `[Unit]\nDescription=OpenPocket agent\nAfter=network-online.target\n\n[Service]\nExecStart=${node} ${file} run\nRestart=always\nRestartSec=5\nEnvironment=PATH=${process.env.PATH}\nEnvironment=OPENPOCKET_SERVICE=systemd\n\n[Install]\nWantedBy=default.target\n`);
      execFileSync('systemctl', ['--user', 'daemon-reload']);
      execFileSync('systemctl', ['--user', 'enable', '--now', 'openpocket-agent.service']);
      try { execFileSync('loginctl', ['enable-linger', process.env.USER || '']); } catch { /* keeps running when logged out, if allowed */ }
      return true;
    }
    if (platform() === 'darwin') {
      const plist = join(homedir(), 'Library', 'LaunchAgents', 'com.openpocket.agent.plist');
      mkdirSync(dirname(plist), { recursive: true });
      writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>com.openpocket.agent</string>\n<key>ProgramArguments</key><array><string>${node}</string><string>${file}</string><string>run</string></array>\n<key>EnvironmentVariables</key><dict><key>PATH</key><string>${process.env.PATH}</string><key>OPENPOCKET_SERVICE</key><string>launchd</string></dict>\n<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>\n<key>StandardOutPath</key><string>${join(HOME, 'agent.log')}</string><key>StandardErrorPath</key><string>${join(HOME, 'agent.log')}</string>\n</dict></plist>\n`);
      try { execFileSync('launchctl', ['unload', plist], { stdio: 'ignore' }); } catch { /* not loaded */ }
      execFileSync('launchctl', ['load', plist]);
      return true;
    }
  } catch (err) { log('autostart failed:', err.message); }
  return false;
}

// ---- the run log -------------------------------------------------------------------------------------------------------
// Every line goes to ~/.openpocket/runs/<job>/run.log at once and to OpenPocket every two seconds (and at each phase).
// A failed send keeps its text for the next one (up to 1 MB), so a short network gap loses nothing.
export class RunLog {
  constructor(file, send, { everyMs = 2000 } = {}) {
    this.file = file; this.send = send; this.buf = ''; this.phase = null; this.phaseSent = true; this.sending = null;
    mkdirSync(dirname(file), { recursive: true });
    this.timer = everyMs ? setInterval(() => void this.flush(), everyMs) : null;
    this.timer?.unref?.();
  }
  line(text) {
    const stamp = new Date().toISOString().slice(11, 19);
    const body = String(text ?? '').replace(/\r/g, '').split('\n').map((l) => `${stamp} ${l}`).join('\n') + '\n';
    try { appendFileSync(this.file, body); } catch { /* the disk is full: OpenPocket still gets it */ }
    this.buf = (this.buf + body).slice(-1024 * 1024);
  }
  setPhase(phase, title) {
    this.phase = phase; this.phaseSent = false;
    this.line(`== ${title} ==`);
    void this.flush();
  }
  async flush() {
    if (this.sending) return this.sending;
    if (!this.buf && this.phaseSent) return;
    const text = this.buf, phase = this.phase;
    this.buf = ''; this.phaseSent = true;
    this.sending = Promise.resolve(this.send({ text, phase })).catch(() => { this.buf = (text + this.buf).slice(-1024 * 1024); this.phaseSent = false; }).finally(() => { this.sending = null; });
    return this.sending;
  }
  async close() { if (this.timer) clearInterval(this.timer); await this.sending; await this.flush(); }
}

// Last lines of command output, for the log.
const tailText = (t, n = 6000) => { const x = String(t ?? '').trimEnd(); return x.length > n ? `…${x.slice(-n)}` : x; };

// The lease is renewed three times per lease (OpenPocket gives 60 s), at most every 30 s.
export const renewEvery = (leaseSeconds) => Math.max(5000, Math.min(30000, Math.floor(((Number(leaseSeconds) || 60) * 1000) / 3)));

// ---- preview slots (OP #551, plan #475 phase 2 and 5) ---------------------------------------------------------------------
// A preview host keeps a few versions (task branches) of the projects it serves running, so opening one is instant. OpenPocket
// decides which (previewhost.ts) and says so in each heartbeat; this side only does it: a worktree per version cut from the
// project's mirror, one shared dependency cache per project, a dev server per version, follow new commits without a rebuild.
// Nothing here runs for a machine that is not a preview host, or for a project it does not serve.
export const previewDir = (repo, taskId, home = HOME) => join(home, 'preview', safeName(repo), String(taskId));
// OP #596 (plan #590 part 2): what a version's dev server prints is kept in a file beside the versions, outside the project:
// ~/.openpocket/preview/<owner__repo>/<task id>.log (the version itself is ~/.openpocket/preview/<owner__repo>/<task id>/).
// Last 100 KB, removed 7 days after the last write. The tail of it is the failure reason OpenPocket shows to people who manage machines.
export const previewLog = (repo, taskId, home = HOME) => join(home, 'preview', safeName(repo), `${taskId}.log`);
export const LOG_KEEP = 100 * 1024;
export const LOG_DAYS = 7;
export const LOG_LINES = 30;
export const LOG_CHARS = 6000;
export function trimLog(file, keep = LOG_KEEP) {
  const b = readFileSync(file);
  if (b.length > keep) writeFileSync(file, b.subarray(b.length - keep));
}
export function appendLog(file, chunk, keep = LOG_KEEP) {
  appendFileSync(file, chunk);
  if (statSync(file).size > keep * 2) trimLog(file, keep);
}
// The last lines of a log, secrets the version was started with blanked out, short enough for one heartbeat.
export function logTail(file, secretValues = [], lines = 10, chars = 900) {
  if (!existsSync(file)) return '';
  let text = readFileSync(file, 'utf8').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  for (const v of secretValues) if (typeof v === 'string' && v.length >= 6) text = text.split(v).join('***');
  return text.trim().split('\n').slice(-lines).join('\n').slice(-chars);
}
export function pruneLogs(home = HOME, now = Date.now(), days = LOG_DAYS) {
  const root = join(home, 'preview');
  if (!existsSync(root)) return 0;
  let n = 0;
  for (const d of readdirSync(root)) {
    const dir = join(root, d);
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const f of names.filter((x) => x.endsWith('.log'))) {
      try { if (now - statSync(join(dir, f)).mtimeMs > days * 86_400_000) { rmSync(join(dir, f), { force: true }); n++; } } catch { /* gone */ }
    }
  }
  return n;
}
export const SLOT_PORT_BASE = 44000;
// A port per version: its own, unless that one is taken by another version.
export function slotPort(taskId, taken = []) {
  let p = SLOT_PORT_BASE + (taskId % 1000);
  while (taken.includes(p)) p = SLOT_PORT_BASE + ((p - SLOT_PORT_BASE + 1) % 2000);
  return p;
}
export const lockFileOf = (dir) => ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].map((f) => join(dir, f)).find(existsSync) ?? null;
export const lockHash = (dir) => { const f = lockFileOf(dir); return f ? sha(readFileSync(f)) : null; };

// -- preview secrets: sealed to this machine's key by OpenPocket, kept sealed on disk (plan #475 Q11) --
const INFO = Buffer.from('openpocket-preview-secrets-v1');
const PREVIEW_KEY = (home = HOME) => join(home, 'preview-key.json');
const PREVIEW_SECRETS = (home = HOME) => join(home, 'preview-secrets.json');
const writePrivate = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text, { mode: 0o600 }); try { chmodSync(file, 0o600); } catch { /* windows */ } };
// The x25519 key pair of this machine. The private half stays in a 0600 file and never leaves.
export function previewKeys(home = HOME) {
  const f = PREVIEW_KEY(home);
  if (existsSync(f)) { try { const k = JSON.parse(readFileSync(f, 'utf8')); if (k.publicKey && k.privateKey) return k; } catch { /* make a new one */ } }
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const k = { publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') };
  writePrivate(f, JSON.stringify(k));
  return k;
}
export function openSealed(privateKeyB64, s) {
  const priv = createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey({ key: Buffer.from(s.epk, 'base64'), format: 'der', type: 'spki' });
  const key = Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey: priv, publicKey: pub }), Buffer.alloc(0), INFO, 32));
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
  d.setAuthTag(Buffer.from(s.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(s.ct, 'base64')), d.final()]).toString('utf8'));
}
// What is on disk: { "<projectId>": { digest, sealed } }, still sealed. Only this machine's private key reads it.
export function storeSecrets(bundle, keep = null, home = HOME) {
  const f = PREVIEW_SECRETS(home);
  let cur = {};
  try { cur = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; } catch { cur = {}; }
  if (keep) for (const id of Object.keys(cur)) if (!keep.includes(id)) delete cur[id];
  for (const [id, b] of Object.entries(bundle ?? {})) if (b && typeof b.digest === 'string' && b.sealed) cur[id] = { digest: b.digest, sealed: b.sealed };
  writePrivate(f, JSON.stringify(cur));
  return cur;
}
export const secretDigests = (home = HOME) => { try { return Object.fromEntries(Object.entries(JSON.parse(readFileSync(PREVIEW_SECRETS(home), 'utf8'))).map(([id, b]) => [id, b.digest])); } catch { return {}; } };
export function readSecrets(projectId, home = HOME) {
  try {
    const b = JSON.parse(readFileSync(PREVIEW_SECRETS(home), 'utf8'))[String(projectId)];
    return b ? openSealed(previewKeys(home).privateKey, b.sealed) : {};
  } catch { return {}; }
}
// The environment of a slot: the project's preview secrets, then the host's own lines. A secret never wins over those, and
// APP_ENV is always preview. Prod's secrets are never on this machine for this to mix up.
export const slotEnv = (secrets, own) => ({ ...secrets, ...own, APP_ENV: 'preview' });

// ---- local preview database (OP #679, plan #675 task 1) --------------------------------------------------------------
// One throwaway Postgres server per machine in ~/.openpocket/pg, one database per version. The project declares what it
// needs in .openpocket/project.json ("database": { engine, schema, seed } | false). Only the machine's own server is ever
// used: a DATABASE_URL from the environment, a repo's .env or its secrets never reaches a preview.
export const POSTGRES_INSTALL = 'brew install postgresql@16';
// Same words as previewDatabaseReason('postgres_missing') in apps/api/src/status.ts (a test keeps them equal).
export const postgresMissingReason = (machine) => `Postgres is not installed on ${machine}. Install it once with: ${POSTGRES_INSTALL}`;
export const PG_IDLE_MS = 2 * 60 * 60_000;
export const SEED_TIMEOUT_MS = 60_000;
const PG_TOOLS = ['initdb', 'pg_ctl', 'psql'];
const PG_DIRS = ['/opt/homebrew/opt/postgresql@18/bin', '/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin', '/opt/homebrew/opt/postgresql@15/bin', '/opt/homebrew/opt/postgresql@14/bin', '/opt/homebrew/bin', '/usr/local/opt/postgresql@17/bin', '/usr/local/opt/postgresql@16/bin', '/usr/local/opt/postgresql@15/bin', '/usr/local/opt/postgresql@14/bin', '/usr/local/bin', '/usr/lib/postgresql/18/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', '/usr/lib/postgresql/14/bin'];
// The folder that holds initdb, pg_ctl and psql: PATH first, then Homebrew. Null: Postgres is not installed.
export function findPostgres(pathVar = process.env.PATH ?? '', extra = PG_DIRS) {
  for (const dir of [...pathVar.split(delimiter).filter(Boolean), ...extra]) if (PG_TOOLS.every((t) => existsSync(join(dir, t)))) return dir;
  return null;
}
export const pgDir = (home = HOME) => join(home, 'pg');
// The declaration. `false` or no database at all: null (nothing is made, no DATABASE_URL). Otherwise { engine, schema, seed }.
export function databaseContract(dir) {
  let decl;
  try { decl = JSON.parse(readFileSync(join(dir, '.openpocket', 'project.json'), 'utf8'))?.database; } catch { decl = undefined; }
  if (decl === false) return null;
  const schemaFile = 'db/schema.sql';
  if (decl === undefined || decl === null || decl === true) return existsSync(join(dir, schemaFile)) ? { engine: 'postgres', schema: schemaFile, seed: null } : null;
  if (typeof decl !== 'object') throw new Error('.openpocket/project.json: "database" must be an object or false.');
  const engine = decl.engine ?? 'postgres';
  if (engine !== 'postgres') throw new Error(`.openpocket/project.json: database engine "${engine}" is not supported on a preview machine (only postgres).`);
  const schema = decl.schema === undefined ? (existsSync(join(dir, schemaFile)) ? schemaFile : null) : decl.schema;
  if (schema !== null && (typeof schema !== 'string' || !schema || schema.startsWith('/') || schema.split('/').includes('..'))) throw new Error('.openpocket/project.json: database.schema must be a file path inside the repository.');
  if (schema && !existsSync(join(dir, schema))) throw new Error(`.openpocket/project.json: database.schema ${schema} does not exist in this version.`);
  const seed = decl.seed === undefined || decl.seed === null || decl.seed === false ? null : decl.seed;
  if (seed !== null && (typeof seed !== 'string' || !seed.trim())) throw new Error('.openpocket/project.json: database.seed must be a command.');
  return { engine: 'postgres', schema, seed };
}
// Changes when the schema file, the seed command or the seed file it names changes: then the database is made again.
export function databaseDigest(dir, c) {
  const h = createHash('sha256');
  h.update(`schema:${c.schema ? readFileSync(join(dir, c.schema), 'utf8') : ''}\nseed:${c.seed ?? ''}\n`);
  for (const w of (c.seed ?? '').split(/\s+/)) { const f = join(dir, w); if (w && !w.startsWith('-') && !w.startsWith('/') && !w.includes('..') && existsSync(f) && statSync(f).isFile()) h.update(`file:${w}:${readFileSync(f)}\n`); }
  return h.digest('hex').slice(0, 16);
}
export const databaseName = (repo, taskId) => `op_${repo.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30)}_${taskId}`;
// The environment of a launched version: nothing inherited from the agent's own environment ever supplies DATABASE_URL.
export function launchEnv(base, env) {
  const out = { ...base, ...env };
  if (!env.DATABASE_URL) delete out.DATABASE_URL;
  return out;
}
const freePort = (from) => new Promise((resolve) => { const next = (p) => { const s = createServer(); s.once('error', () => next(p + 1)); s.listen(p, '127.0.0.1', () => s.close(() => resolve(p))); }; next(from); });

export class LocalPostgres {
  constructor({ home = HOME, machine = 'this machine', pathVar, extra, run = execFileP, now = () => Date.now() } = {}) {
    this.home = home; this.machine = machine; this.pathVar = pathVar; this.extra = extra; this.run = run; this.now = now;
    this.lastUsed = 0;
    this.chain = Promise.resolve();
  }
  bin() { return findPostgres(this.pathVar, this.extra); }
  // Sent in every heartbeat (capabilities.postgres): the server knows before it assigns a version.
  available() { return this.bin() !== null; }
  get dir() { return pgDir(this.home); }
  get meta() { return join(this.dir, 'dbs.json'); }
  readMeta() { try { return JSON.parse(readFileSync(this.meta, 'utf8')); } catch { return {}; } }
  writeMeta(m) { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.meta, JSON.stringify(m, null, 2)); }
  // Serialised: two versions starting at once never race on the server or on one database.
  exclusive(fn) { const r = this.chain.then(fn); this.chain = r.catch(() => undefined); return r; }
  async tool(name, args, opts = {}) { return this.run(join(this.bin(), name), args, { env: { ...process.env, PGCLIENTENCODING: 'UTF8' }, ...opts }); }
  async running() { try { await this.tool('pg_ctl', ['-D', join(this.dir, 'data'), 'status']); return true; } catch { return false; } }
  port() { try { return Number(readFileSync(join(this.dir, 'port'), 'utf8')); } catch { return 0; } }
  url(name) { return `postgres://openpocket@127.0.0.1:${this.port()}/${name}`; }
  async sql(db, text) { return (await this.tool('psql', ['-h', '127.0.0.1', '-p', String(this.port()), '-U', 'openpocket', '-d', db, '-v', 'ON_ERROR_STOP=1', '-Atqc', text])).stdout; }
  // Started on demand, listens on 127.0.0.1 only, trust auth for the local user. The data folder is made once.
  async ensureServer() {
    if (!this.bin()) throw new Error(postgresMissingReason(this.machine));
    const data = join(this.dir, 'data');
    mkdirSync(this.dir, { recursive: true });
    if (!existsSync(join(data, 'PG_VERSION'))) await this.tool('initdb', ['-D', data, '-U', 'openpocket', '--auth=trust', '-E', 'UTF8', '--no-locale']);
    if (!(await this.running())) {
      const port = await freePort(this.port() || 54320);
      writeFileSync(join(this.dir, 'port'), String(port));
      await this.tool('pg_ctl', ['-D', data, '-l', join(this.dir, 'server.log'), '-w', '-t', '30', '-o', `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${this.dir} -c fsync=off -c synchronous_commit=off -c full_page_writes=off`, 'start']);
    }
    this.lastUsed = this.now();
  }
  async databases() { return (await this.sql('postgres', "SELECT datname FROM pg_database WHERE datname LIKE 'op\\_%' ORDER BY 1")).split('\n').filter(Boolean); }
  async dropNamed(name) { await this.sql('postgres', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); const m = this.readMeta(); delete m[name]; this.writeMeta(m); }
  // Ready database for one version: the url to hand to .openpocket/dev.sh, or null when the project declares none. Throws one
  // plain sentence when it cannot be made (the version then fails with it instead of starting without a url).
  // `seedRun(command, env)` runs the seed in the version's folder; it is injected so the log of the version gets the output.
  prepare({ repo, taskId, dir, seedRun }) {
    return this.exclusive(async () => {
      const c = databaseContract(dir);
      if (!c) return null;
      if (!this.bin()) throw new Error(postgresMissingReason(this.machine));
      await this.ensureServer();
      const name = databaseName(repo, taskId);
      const digest = databaseDigest(dir, c);
      const meta = this.readMeta();
      const have = (await this.databases()).includes(name);
      if (have && meta[name]?.digest === digest) return { url: this.url(name), digest, reused: true, name };
      if (have) await this.dropNamed(name);
      await this.sql('postgres', `CREATE DATABASE "${name}"`);
      try {
        if (c.schema) await this.tool('psql', ['-h', '127.0.0.1', '-p', String(this.port()), '-U', 'openpocket', '-d', name, '-v', 'ON_ERROR_STOP=1', '-q', '-f', join(dir, c.schema)]);
      } catch (err) { await this.dropNamed(name).catch(() => undefined); throw new Error(`Loading ${c.schema} into the preview database failed: ${String(err.stderr || err.message).trim().split('\n')[0].slice(0, 300)}`); }
      if (c.seed) {
        try { await seedRun(c.seed, { DATABASE_URL: this.url(name), APP_ENV: 'preview' }); }
        catch (err) { await this.dropNamed(name).catch(() => undefined); throw new Error(`The seed command (${c.seed}) failed: ${String(err.message).split('\n')[0].slice(0, 300)}`); }
      }
      const m = this.readMeta(); m[name] = { digest, taskId, repo, dir }; this.writeMeta(m);
      this.lastUsed = this.now();
      return { url: this.url(name), digest, reused: false, name };
    });
  }
  // Eviction or task end: the version's database goes. Nothing to do when the server is not running.
  drop(repo, taskId) {
    return this.exclusive(async () => {
      if (!this.bin() || !(await this.running())) { const m = this.readMeta(); delete m[databaseName(repo, taskId)]; if (existsSync(this.dir)) this.writeMeta(m); return; }
      await this.dropNamed(databaseName(repo, taskId));
      this.lastUsed = this.now();
    });
  }
  // Agent start: databases of versions that no longer exist (their folder is gone) or that nobody recorded are dropped.
  // Databases of versions that are still there stay, so a plain restart keeps the data.
  dropOrphans(exists = existsSync) {
    return this.exclusive(async () => {
      if (!this.bin() || !existsSync(join(this.dir, 'data', 'PG_VERSION'))) return [];
      if (!(await this.running())) { const m = this.readMeta(); for (const [n, e] of Object.entries(m)) if (!exists(e.dir)) delete m[n]; this.writeMeta(m); return []; }
      const meta = this.readMeta();
      const gone = (await this.databases()).filter((n) => !meta[n] || !exists(meta[n].dir));
      for (const n of gone) await this.dropNamed(n);
      return gone;
    });
  }
  // Called from the loop: the server stops once no database was prepared for `PG_IDLE_MS` and no version holds one.
  idleStop(inUse) {
    return this.exclusive(async () => {
      if (inUse > 0 || this.now() - this.lastUsed < PG_IDLE_MS || !this.bin() || !(await this.running())) return false;
      await this.tool('pg_ctl', ['-D', join(this.dir, 'data'), '-m', 'fast', '-w', 'stop']);
      return true;
    });
  }
  stopServer() { return this.exclusive(async () => { if (this.bin() && (await this.running())) await this.tool('pg_ctl', ['-D', join(this.dir, 'data'), '-m', 'fast', '-w', 'stop']); }); }
}
// The seed runs in the version's folder, 60 seconds at most; its output lands in the version's log.
export function runSeed(command, env, dir, logFile, secretValues = []) {
  return new Promise((resolve, reject) => {
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, `$ ${command}  (seed)\n`);
    const proc = spawn('bash', ['-c', command], { cwd: dir, env: launchEnv(process.env, env), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const keep = (chunk) => { try { appendLog(logFile, chunk); } catch { /* the log is a help */ } };
    proc.stdout.on('data', keep); proc.stderr.on('data', keep);
    const timer = setTimeout(() => { killTree(proc); reject(new Error(`it did not finish in ${SEED_TIMEOUT_MS / 1000} seconds`)); }, SEED_TIMEOUT_MS);
    proc.on('error', (err) => { clearTimeout(timer); reject(err); });
    proc.on('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`it exited with code ${code}. ${logTail(logFile, secretValues, 3, 300).replace(/\n/g, ' ')}`)); });
  });
}

const RETRY_MS = 120_000;
// ---- staying awake and sleep (findings of diagnosis #703) ----
export const AWAKE_PID_FILE = join(HOME, 'caffeinate.pid');
// `-w <pid>`: the hold ends with the agent, even after a crash. `-s` only works on power, the lid still sleeps a laptop.
export const awakeCommand = (os, agentPid) => (os === 'darwin' ? ['caffeinate', ['-i', '-m', '-s', '-w', String(agentPid)]] : os === 'linux' ? ['systemd-inhibit', ['--what=idle:sleep', '--who=OpenPocket agent', '--why=Keeping the machine available', 'sleep', 'infinity']] : null);
export const parseOnBattery = (pmsetBatt) => (/Now drawing from 'Battery Power'/i.test(pmsetBatt) ? true : /Now drawing from 'AC Power'/i.test(pmsetBatt) ? false : null);
export const parseLidClosed = (ioreg) => (/"AppleClamshellState"\s*=\s*Yes/i.test(ioreg) ? true : /"AppleClamshellState"\s*=\s*No/i.test(ioreg) ? false : null);
export const SLEEP_WARNING = 'This Mac will sleep when the lid closes or on battery.';
// A plain warning for the machine card; null when nothing is known to put the machine to sleep.
export const sleepWarning = (os, { onBattery, lidClosed }) => (os === 'darwin' && (onBattery || lidClosed) ? SLEEP_WARNING : null);
// A timer that fires much later than planned means the machine was asleep.
export const WAKE_DRIFT_MS = 30_000;
export const wokeUp = (lastTick, now, intervalMs) => now - lastTick - intervalMs > WAKE_DRIFT_MS;
// A caffeinate left behind by an agent that died without cleaning up (older agents ran it without -w).
export function killStaleAwake(pidFile = AWAKE_PID_FILE, kill = (pid) => process.kill(pid, 'SIGTERM'), isCaffeinate = (pid) => { try { return /caffeinate|systemd-inhibit/.test(execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' })); } catch { return false; } }) {
  try {
    const pid = Number(readFileSync(pidFile, 'utf8'));
    rmSync(pidFile, { force: true });
    if (Number.isInteger(pid) && pid > 1 && isCaffeinate(pid)) { kill(pid); return pid; }
  } catch { /* none */ }
  return null;
}
// Coding worktrees and run folders nobody has used for a while (a follow-up makes the worktree again from the pushed branch).
export const WORKTREE_KEEP_DAYS = 7;
export const RUN_KEEP_DAYS = 14;
export const staleEntries = (entries, now, days, busy = new Set()) => entries.filter((e) => !busy.has(e.path) && now - e.mtimeMs > days * 86_400_000).map((e) => e.path);
// A coding session is its own process group: stopping it takes bash, npm test and node with it, not only the top process.
export function stopTreeOnAbort(proc, signal, kill = killTree) {
  const stop = () => kill(proc);
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
  proc.once?.('close', () => signal.removeEventListener('abort', stop));
}
const killTree = (proc) => { if (!proc?.pid) return; try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill(); } catch { /* gone */ } } };

class PreviewSlots {
  constructor(agent) {
    this.agent = agent;
    this.slots = new Map(); // taskId -> slot
    this.queue = Promise.resolve();
    this.pending = new Set();
    this.active = false; // set once OpenPocket has told this machine it serves previews
    this.routes = null; // OP #552: { domain, opener, projects: [{ projectId, label, repo, versions }] }
    this.dbs = new Map(); // taskId -> { digest, env } the database url of a version (preview data only, kept in memory)
  }
  taken() { return [...this.slots.values()].map((s) => s.port).filter(Boolean); }
  // What goes into the heartbeat's load.slots.
  report() {
    return Object.fromEntries([...this.slots].map(([id, s]) => [id, { state: s.state, reason: s.reason ?? null, port: s.port ?? null, sha: s.sha ?? null, lastRequestAt: s.lastRequestAt ?? null, openedAt: s.openedAt ?? null, ...(s.dbDigest ? { db: s.dbDigest } : {}), ...(s.localDb ? { localDb: s.localDb } : {}) }]));
  }
  // The proxy saw a request for this version (the switcher opened it).
  touch(taskId, opened = false) { const s = this.slots.get(taskId); if (!s) return; s.lastRequestAt = Date.now(); if (opened) s.openedAt = Date.now(); }
  // Someone asked for a version that is not running: a `cold` placeholder carries the request to OpenPocket in the next heartbeat.
  ask(project, v, retry = false) {
    const s = this.slots.get(v.taskId);
    if (s) { s.openedAt = Date.now(); if (retry && s.state === 'failed') s.failedAt = 0; return; }
    this.slots.set(v.taskId, { repo: project.repo, projectId: project.projectId, branch: null, number: v.number, dir: null, port: null, state: 'cold', reason: null, proc: null, sha: null, lockSha: null, lastRequestAt: null, openedAt: Date.now() });
  }
  portOf(taskId) { const s = this.slots.get(taskId); return s?.state === 'warm' ? s.port : null; }

  // The heartbeat's answer. Null: this machine serves nothing (any more): everything running stops, worktrees stay.
  apply(a) {
    if (!a) { this.routes = null; if (this.slots.size) this.stopAll('This machine no longer serves previews.'); return; }
    this.active = true;
    this.routes = a.routes ?? null;
    // Database urls of versions arrive sealed, once per change; a running version on another url restarts on the new one.
    for (const [id, d] of Object.entries(a.slotDb ?? {})) {
      const taskId = Number(id);
      try {
        if (d.sealed) this.dbs.set(taskId, { digest: d.digest, env: openSealed(previewKeys().privateKey, d.sealed) });
        const have = this.dbs.get(taskId);
        const s = this.slots.get(taskId);
        if (have && s && s.state === 'warm' && (s.dbDigest ?? null) !== have.digest) this.enqueue(() => this.relaunch(taskId));
      } catch (err) { log('preview db:', err.message); }
    }
    // Bundles OpenPocket sent are stored still sealed; a project it no longer lists has its bundle dropped.
    try { if (a.secrets || a.secretDigests) storeSecrets(a.secrets, a.secretDigests ? Object.keys(a.secretDigests) : null); } catch (err) { log('preview secrets:', err.message); }
    // OP #598: Try again on the Machines page: skip the two-minute wait for these.
    for (const id of a.retry ?? []) { const s = this.slots.get(id); if (s && s.state === 'failed') s.failedAt = 0; }
    for (const s of a.stop ?? []) this.stop(s.taskId, `Stopped: ${s.why}`);
    for (const id of a.remove ?? []) this.remove(id);
    for (const f of a.follow ?? []) this.enqueue(() => this.follow(f.taskId, f.sha));
    for (const o of a.start ?? []) {
      const s = this.slots.get(o.taskId);
      if (this.pending.has(o.taskId)) continue;
      // A version that failed is tried again after two minutes, not at every heartbeat.
      if (s && (s.state === 'warm' || s.state === 'starting' || (s.state === 'failed' && Date.now() - (s.failedAt ?? 0) < RETRY_MS))) continue;
      this.pending.add(o.taskId);
      this.enqueue(() => this.start(o).finally(() => this.pending.delete(o.taskId)));
    }
  }
  enqueue(fn) { this.queue = this.queue.then(fn).catch((err) => log('preview slot:', err.message)); }

  async ensureMirror(repo) {
    const mirror = mirrorDir(repo);
    mkdirSync(dirname(mirror), { recursive: true });
    if (!existsSync(mirror)) {
      try { await execFileP('git', ['clone', '--bare', `https://github.com/${repo}.git`, mirror]); }
      catch { rmSync(mirror, { recursive: true, force: true }); await execFileP('git', ['clone', '--bare', `git@github.com:${repo}.git`, mirror]); }
      await this.agent.git(mirror, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
    }
    await this.agent.fetchMirror(mirror);
    return mirror;
  }

  async start(o) {
    try { pruneLogs(); } catch { /* best effort */ }
    const dir = previewDir(o.repo, o.taskId);
    const prev = this.slots.get(o.taskId);
    const s = { taskId: o.taskId, repo: o.repo, projectId: o.projectId, branch: o.branch, number: o.number, dir, port: prev?.port ?? slotPort(o.taskId, this.taken()), state: 'starting', reason: null, proc: null, sha: prev?.sha ?? null, lockSha: prev?.lockSha ?? null, lastRequestAt: prev?.lastRequestAt ?? null, openedAt: prev?.openedAt ?? null };
    this.slots.set(o.taskId, s);
    try {
      const mirror = await this.ensureMirror(o.repo);
      const ref = `refs/remotes/origin/${o.branch}`;
      if (!(await this.agent.git(mirror, ['rev-parse', '--verify', '--quiet', ref]).catch(() => ''))) throw new Error(`The branch ${o.branch} is not on GitHub yet.`);
      // Detached: a version is read-only code, never a branch anyone commits on, so it cannot clash with a coding worktree.
      // OP #666: a folder that is not a valid checkout is deleted and made again, never a failure.
      if (existsSync(dir) && !(await checkoutIsValid(dir, (d, a) => this.agent.git(d, a)))) {
        rmSync(dir, { recursive: true, force: true });
        await this.agent.git(mirror, ['worktree', 'prune']).catch(() => '');
      }
      if (!existsSync(dir)) { mkdirSync(dirname(dir), { recursive: true }); await this.agent.git(mirror, ['worktree', 'add', '--detach', dir, ref]); }
      else await this.agent.git(dir, ['reset', '--hard', await this.agent.git(mirror, ['rev-parse', ref])]);
      s.sha = await this.agent.git(dir, ['rev-parse', 'HEAD']);
      await this.install(s);
      await this.launch(s);
    } catch (err) {
      s.state = 'failed'; s.failedAt = Date.now(); s.reason = this.failure(s, err);
    }
  }

  // The reason shown for a failed version: one plain line, then the last 30 lines of its log (OP #666).
  failure(s, err) {
    const first = String(err?.message ?? err).split('\n')[0].slice(0, 300);
    const tail = logTail(previewLog(s.repo, s.taskId), Object.values(readSecrets(s.projectId) ?? {}), LOG_LINES, LOG_CHARS);
    return tail ? `${first}\n${tail}` : first;
  }

  // The start script of the default branch, for a version that has none of its own.
  async defaultStartScript(s) {
    const mirror = mirrorDir(s.repo);
    const head = (await this.agent.git(mirror, ['symbolic-ref', '--short', 'HEAD'])).trim();
    return await this.agent.git(mirror, ['show', `refs/remotes/origin/${head}:${START_SCRIPT}`]);
  }

  // Dependencies come from the project's shared cache (installDeps): one install per lockfile change, not per version.
  async install(s) {
    await this.agent.installDeps(s.repo, s.dir, undefined, () => {});
    s.lockSha = lockHash(s.dir);
  }

  async launch(s) {
    let exclude = null;
    try { exclude = resolvePath(s.dir, (await this.agent.git(s.dir, ['rev-parse', '--git-path', 'info/exclude'])).trim()); } catch { /* no git here */ }
    await provideStartScript(s.dir, () => this.defaultStartScript(s), exclude);
    const cmd = startCommand(s.dir, s.port);
    s.state = 'starting'; s.reason = null;
    const db = this.dbs.get(s.taskId);
    s.dbDigest = db?.digest ?? null;
    const logFile = previewLog(s.repo, s.taskId);
    mkdirSync(dirname(logFile), { recursive: true });
    writeFileSync(logFile, `$ ${cmd.cmd} ${cmd.args.join(' ')}\n`);
    // OP #679: no database url from OpenPocket (Neon or a server) means the machine's own: made from the project's
    // declaration (schema, seed) before the server starts. DATABASE_URL is set completely or not at all.
    s.localDb = null;
    let localUrl = null;
    if (!db?.env?.DATABASE_URL) {
      const secrets = readSecrets(s.projectId);
      const r = await this.agent.localDb.prepare({ repo: s.repo, taskId: s.taskId, dir: s.dir, seedRun: (command, own) => runSeed(command, slotEnv(secrets, { ...cmd.env, ...own, OPENPOCKET_PREVIEW_TASK: String(s.number) }), s.dir, logFile, Object.values(secrets ?? {})) });
      if (r) { localUrl = r.url; s.localDb = { source: 'local', state: 'ready', digest: r.digest }; }
    }
    const env = slotEnv(readSecrets(s.projectId), { ...cmd.env, ...(db?.env ?? {}), ...(localUrl ? { DATABASE_URL: localUrl } : {}), OPENPOCKET_PREVIEW_TASK: String(s.number) });
    s.proc = spawn(cmd.cmd, cmd.args, { cwd: s.dir, env: launchEnv(process.env, env), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const proc = s.proc;
    const secretValues = Object.values(readSecrets(s.projectId) ?? {});
    const keep = (chunk) => { try { appendLog(logFile, chunk); } catch { /* the log is a help, not a need */ } };
    proc.stdout.on('data', keep); proc.stderr.on('data', keep);
    const why = (first) => { const tail = logTail(logFile, secretValues, LOG_LINES, LOG_CHARS); return tail ? `${first}\n${tail}` : first; };
    proc.on('exit', () => { if (s.proc === proc && s.state !== 'evicted') { s.state = 'failed'; s.failedAt = Date.now(); s.reason = why(!db && /DATABASE_URL/.test(logTail(logFile, [], 40, 4000)) ? 'The preview database for this version is not ready yet: OpenPocket makes it before the server starts. It is tried again in two minutes, or press Try again.' : 'The dev server stopped.'); } });
    for (let i = 0; i < 90 && s.state === 'starting' && s.proc === proc; i++) {
      await sleep(1000);
      if (await portOpen(s.port) && await appHealthy(s.port, healthPath(s.dir))) { s.state = 'warm'; s.lastRequestAt = s.lastRequestAt ?? null; return; }
    }
    if (s.state === 'starting') { killTree(proc); s.state = 'failed'; s.failedAt = Date.now(); s.reason = why('The dev server did not start in 90 seconds.'); }
  }

  // The version's database url changed (reset, or it arrived after the version started): same worktree, new process.
  async relaunch(taskId) {
    const s = this.slots.get(taskId);
    if (!s || s.state !== 'warm') return;
    killTree(s.proc);
    s.proc = null;
    await this.launch(s).catch((err) => { s.state = 'failed'; s.failedAt = Date.now(); s.reason = this.failure(s, err); });
  }

  // The branch moved: fetch, reset the worktree, reinstall only when the lockfile changed. The dev server reloads by itself;
  // it restarts only after a reinstall. No rebuild, no GitHub run.
  async follow(taskId, sha) {
    const s = this.slots.get(taskId);
    if (!s || (s.state !== 'warm' && s.state !== 'starting') || s.sha === sha) return;
    const mirror = await this.ensureMirror(s.repo);
    const ref = `refs/remotes/origin/${s.branch}`;
    await this.agent.git(s.dir, ['reset', '--hard', await this.agent.git(mirror, ['rev-parse', ref])]);
    s.sha = await this.agent.git(s.dir, ['rev-parse', 'HEAD']);
    const now = lockHash(s.dir);
    if (now !== s.lockSha) {
      rmSync(join(s.dir, 'node_modules'), { recursive: true, force: true });
      killTree(s.proc);
      s.proc = null;
      await this.install(s);
      await this.launch(s);
    }
  }

  // Stops the process, keeps the worktree and its dependencies: starting it again takes seconds.
  stop(taskId, why = 'Stopped') {
    const s = this.slots.get(taskId);
    if (!s) return;
    const proc = s.proc; s.proc = null;
    killTree(proc);
    s.state = 'evicted'; s.reason = why; s.localDb = null;
    this.agent.localDb.drop(s.repo, taskId).catch((err) => log('preview database:', err.message));
  }
  stopAll(why) { for (const id of this.slots.keys()) this.stop(id, why); }
  // The task ended (or the version sat unused for a week): process and worktree both go.
  remove(taskId) {
    const s = this.slots.get(taskId);
    if (s) { killTree(s.proc); this.slots.delete(taskId); this.agent.localDb.drop(s.repo, taskId).catch((err) => log('preview database:', err.message)); }
    const dir = s?.dir ?? null;
    if (dir && existsSync(dir)) {
      const mirror = mirrorDir(s.repo);
      void this.agent.git(mirror, ['worktree', 'remove', '--force', dir]).catch(() => rmSync(dir, { recursive: true, force: true }));
    }
  }
  killAll() { for (const s of this.slots.values()) killTree(s.proc); }
  // Versions that hold a local database right now (the server is not stopped while any is warm or starting).
  localDbInUse() { return [...this.slots.values()].filter((s) => s.localDb && (s.state === 'warm' || s.state === 'starting')).length; }
}

// ---- the agent -------------------------------------------------------------------------------------------------------
class Agent {
  constructor(cfg) {
    this.cfg = cfg;
    this.api = new Api(cfg.url, cfg.credential);
    this.key = sha(cfg.credential);
    this.jobs = new Map(); // jobId -> { taskId, abort }
    this.capacity = 1;
    this.settings = { allowApp: false, allowSimulator: false, allowBrowser: false, keepAvailable: false, authMode: 'subscription' };
    this.tunnel = { state: 'off', hostname: null, mode: null, reason: 'Waiting for the first heartbeat.' };
    this.tunnelProc = null;
    this.awakeProc = null; // caffeinate / systemd-inhibit holding the machine awake
    this.awakeWhy = null;
    this.awake = { state: 'off', reason: null };
    this.sleepFacts = {};
    this.pullAbort = null; // ends the waiting /next call, e.g. after a wake from sleep
    this.grant = null;
    this.previews = new Map(); // taskId -> { proc, port, state, reason, lastUse }
    this.localDb = new LocalPostgres({ machine: cfg.name }); // OP #679: one throwaway Postgres per machine for previews
    this.slots = new PreviewSlots(this); // preview host versions (OP #551)
    this.busySlots = new Set(); // OP #720: task slots a run is in right now (slotKey)
    this.slotSettings = { ...SLOT_DEFAULTS };
    this.tidying = false;
    this.opens = []; // OP #552: who opened which version, sent with the next heartbeat
    this.stopped = false;
    this.startedAt = new Date().toISOString();
    // A fresh id per start (OP #532): with the job list and the uptime in every heartbeat, OpenPocket releases at once the jobs
    // a previous start of the agent was running, instead of showing them as running here until a lease times out.
    this.bootId = randomBytes(8).toString('hex');
    this.power = { state: 'off', reason: null };
    this.powerAsked = null;
    // Last settings from OpenPocket: used at boot until the first heartbeat gets through (the network may come up late).
    try { if (existsSync(SETTINGS)) this.settings = { ...this.settings, ...JSON.parse(readFileSync(SETTINGS, 'utf8')) }; } catch { /* ignore */ }
  }

  authMode() { return this.settings.authMode === 'api_key' && process.env.ANTHROPIC_API_KEY ? 'api_key' : 'subscription'; }

  // ~/.openpocket/runs/current.json: what runs now, read by `status` and `logs`.
  writeCurrent() {
    const runs = [...this.jobs.entries()].map(([id, j]) => ({ jobId: id, taskId: j.taskId, title: j.title ?? '', repo: j.repo ?? '', branch: j.branch ?? '', startedAt: j.startedAt, phase: j.phase ?? null, log: j.logFile ?? null }));
    try { mkdirSync(RUNS, { recursive: true }); writeFileSync(CURRENT, JSON.stringify({ pid: process.pid, machine: this.cfg.name, url: this.cfg.url, at: new Date().toISOString(), runs }, null, 2)); } catch { /* read-only home */ }
  }

  async heartbeat() {
    const previews = {};
    for (const [id, p] of this.previews) previews[id] = { state: p.state, reason: p.reason ?? null };
    const host = this.slots.active || this.slots.slots.size > 0;
    const body = { ...(host ? { previewKey: previewKeys().publicKey, previewDigests: secretDigests() } : {}), version: VERSION, authMode: this.authMode(), wantTunnel: this.settings.allowApp, jobs: [...this.jobs.keys()], bootId: this.bootId, uptime: Math.round(process.uptime() * 10) / 10, load: { startedAt: this.startedAt, bootAt: new Date(Date.now() - uptime() * 1000).toISOString(), service: process.env.OPENPOCKET_SERVICE || null, power: this.power, running: this.jobs.size, capacity: this.capacity, platform: platform(), tunnel: this.tunnel, awake: this.awake, previews, capabilities: { postgres: this.localDb.available() }, warm: this.warmReport(), ...(host ? { slots: this.slots.report() } : {}) } };
    const opens = this.opens.splice(0, 200);
    if (opens.length) body.previewOpens = opens;
    let hb;
    try { hb = await this.api.call('/heartbeat', { method: 'POST', body }); } catch (err) { this.opens.unshift(...opens); throw err; }
    this.capacity = hb.capacity ?? this.capacity;
    const moved = followServerUrl(this.cfg.url, hb.serverUrl);
    if (moved) {
      log(`OpenPocket moved from ${this.cfg.url} to ${moved}; following it.`);
      this.cfg.url = moved; this.api = new Api(moved, this.cfg.credential); saveConfig(this.cfg);
    }
    if (hb.settings) { this.settings = hb.settings; try { writeFileSync(SETTINGS, JSON.stringify(hb.settings)); } catch { /* read-only home */ } }
    this.disabled = !!hb.disabled;
    if (hb.slots) this.slotSettings = slotSettings(hb.slots);
    this.readSleepFacts();
    this.syncAwake();
    this.syncPower();
    for (const id of hb.stop ?? []) this.jobs.get(id)?.abort('stopped from OpenPocket');
    if (hb.tunnel) this.grant = hb.tunnel;
    await this.manageTunnel().catch((err) => { this.tunnel = { state: 'down', hostname: this.tunnel.hostname, mode: this.tunnel.mode, reason: `Tunnel problem: ${err.message}`.slice(0, 200) }; });
    this.sweepPreviews();
    this.slots.apply(hb.previews ?? null);
  }

  // ---- Staying awake ----
  // "Keep available" on: hold the machine awake all the time (the screen follows the Mac's own display setting; the agent never switches it off).
  // Off: hold it only while a job runs. macOS caffeinate (-i idle sleep, -s too while on power), Linux systemd-inhibit.
  syncAwake() {
    const keep = !!this.settings.keepAvailable && !this.disabled;
    const why = keep ? 'keep' : this.jobs.size > 0 ? 'job' : null;
    if (why === this.awakeWhy && (why === null || this.awakeProc)) return;
    this.releaseAwake();
    this.awakeWhy = why;
    if (!why) { this.awake = { state: 'off', reason: null }; return; }
    const os = platform();
    const cmd = awakeCommand(os, process.pid);
    if (!cmd) { this.awake = { state: 'unsupported', reason: `staying awake is only done on macOS and Linux (this is ${os}).` }; return; }
    try {
      const proc = spawn(cmd[0], cmd[1], { stdio: 'ignore' });
      proc.on('error', (err) => { if (this.awakeProc === proc) { this.awakeProc = null; this.awakeWhy = null; this.awake = { state: 'unsupported', reason: `${cmd[0]} is not available (${err.code ?? err.message}).` }; } });
      proc.on('exit', () => { if (this.awakeProc === proc) { this.awakeProc = null; this.awakeWhy = null; } });
      proc.unref();
      this.awakeProc = proc;
      if (proc.pid) { try { mkdirSync(HOME, { recursive: true }); writeFileSync(AWAKE_PID_FILE, String(proc.pid)); } catch { /* read-only home */ } }
      this.awake = { state: why === 'keep' ? 'on' : 'off', reason: null, ...this.sleepFacts };
      // OP #709: never `pmset displaysleepnow` here. It locked the screen and switched the monitor off whenever a hold started
      // (a job ended, the agent restarted), also while the owner was typing or on a call. The display follows the Mac's own setting.
    } catch (err) { this.awake = { state: 'unsupported', reason: String(err.message).slice(0, 150) }; }
  }
  // macOS "start up automatically after a power failure" (pmset autorestart). Changing it needs root: the agent tries
  // `sudo -n` (works when sudo is passwordless) and otherwise says the one command to run by hand.
  syncPower() {
    const want = !!this.settings.autoRestart;
    if (this.powerAsked === want) return;
    this.powerAsked = want;
    if (platform() !== 'darwin') { this.power = { state: want ? 'unsupported' : 'off', reason: want ? 'this is only done on macOS; on other systems set "restore on AC power loss" in the BIOS.' : null }; return; }
    const v = want ? '1' : '0';
    const fail = () => { this.power = { state: 'needs_command', reason: `run once in Terminal: sudo pmset -a autorestart ${v}` }; this.powerAsked = null; };
    execFile('sudo', ['-n', 'pmset', '-a', 'autorestart', v], (err) => {
      if (err) return fail();
      execFile('pmset', ['-g'], (e2, out) => {
        const on = /autorestart\s+1/.test(String(out));
        this.power = on === want ? { state: want ? 'on' : 'off', reason: null } : { state: 'needs_command', reason: `run once in Terminal: sudo pmset -a autorestart ${v}` };
      });
    });
  }
  releaseAwake() { if (this.awakeProc) { try { this.awakeProc.kill(); } catch { /* gone */ } this.awakeProc = null; rmSync(AWAKE_PID_FILE, { force: true }); } }
  // Power source and lid, read each heartbeat on a Mac; the card shows the plain warning.
  readSleepFacts() {
    if (platform() !== 'darwin') return;
    execFile('pmset', ['-g', 'batt'], (e1, batt) => execFile('ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '4'], (e2, io) => {
      const onBattery = e1 ? null : parseOnBattery(String(batt)), lidClosed = e2 ? null : parseLidClosed(String(io));
      this.sleepFacts = { onBattery, lidClosed, warning: sleepWarning('darwin', { onBattery, lidClosed }) };
      this.awake = { ...this.awake, ...this.sleepFacts };
    }));
  }

  // ---- Cloudflare Tunnel: installed and run by the agent itself ----
  async cloudflared() {
    const found = process.env.CLOUDFLARED_BIN || (await execFileP(platform() === 'win32' ? 'where' : 'which', ['cloudflared']).then((r) => r.stdout.trim().split('\n')[0]).catch(() => ''));
    if (found) return found;
    const bin = join(HOME, 'bin', platform() === 'win32' ? 'cloudflared.exe' : 'cloudflared');
    if (existsSync(bin)) return bin;
    const asset = cloudflaredAsset();
    if (!asset) throw new Error(`No cloudflared build for ${platform()}`);
    mkdirSync(join(HOME, 'bin'), { recursive: true });
    log(`Downloading cloudflared (${asset.name})…`);
    const res = await fetch(`https://github.com/cloudflare/cloudflared/releases/latest/download/${asset.name}`, { redirect: 'follow' });
    if (!res.ok) throw new Error(`cloudflared download failed (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (asset.tgz) {
      const tgz = join(HOME, 'bin', 'cloudflared.tgz');
      writeFileSync(tgz, buf);
      execFileSync('tar', ['-xzf', tgz, '-C', join(HOME, 'bin')]);
      rmSync(tgz, { force: true });
    } else writeFileSync(bin, buf);
    chmodSync(bin, 0o755);
    return bin;
  }

  async manageTunnel() {
    const want = this.settings.allowApp && !this.disabled;
    if (!want) {
      if (this.tunnelProc) { this.tunnelProc.kill(); this.tunnelProc = null; }
      this.tunnel = { state: 'off', hostname: null, mode: null, reason: 'Running the app on this machine is switched off on the Machines page.' };
      return;
    }
    const named = this.grant?.mode === 'named' ? this.grant : null;
    if (this.tunnelProc && this.tunnelProc.mode === (named ? 'named' : 'quick')) return;
    if (this.tunnelProc) { this.tunnelProc.kill(); this.tunnelProc = null; }
    this.startProxy();
    this.tunnel = { state: 'starting', hostname: named?.hostname ?? null, mode: named ? 'named' : 'quick', reason: null };
    const bin = await this.cloudflared();
    const args = named ? ['tunnel', '--no-autoupdate', 'run', '--token', named.token] : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PROXY_PORT}`];
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.mode = named ? 'named' : 'quick';
    this.tunnelProc = proc;
    let buf = '';
    const onData = (d) => {
      buf = (buf + d).slice(-4000);
      if (!named) { const u = quickUrl(buf); if (u && this.tunnelProc === proc) this.tunnel = { state: 'up', hostname: u.replace('https://', ''), mode: 'quick', reason: null }; }
      else if (/Registered tunnel connection/i.test(buf) && this.tunnelProc === proc) this.tunnel = { state: 'up', hostname: named.hostname, mode: 'named', reason: null };
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      if (this.tunnelProc === proc) { this.tunnelProc = null; this.tunnel = { state: 'down', hostname: this.tunnel.hostname, mode: this.tunnel.mode, reason: `The tunnel stopped (exit ${code}); it restarts at the next heartbeat.` }; }
    });
  }

  // ---- the fixed preview addresses (OP #552): the proxy routes by hostname ----
  // Returns the project and what the host is when the request is for a served project's address, else null (old behaviour).
  previewTarget(req) {
    const r = this.slots.routes;
    if (!r?.domain) return null;
    const m = parseHost(req.headers.host, r.domain);
    const project = m && r.projects.find((p) => p.label === m.label);
    return project ? { m, project, routes: r } : null;
  }
  // The signed-in user: a cookie this proxy issued, bound to this machine and project. Null without one.
  previewUser(req, t) {
    const cookie = new RegExp(`(?:^|;\\s*)${PREVIEW_COOKIE}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1];
    const c = cookie && verifyPreviewToken(this.key, decodeURIComponent(cookie));
    return c && c.m === this.cfg.machineId && c.p === t.project.projectId ? c : null;
  }
  // OP #686: the `task` parameter is a ref (OP-644, any case); the version number and the older internal id still work.
  findVersion(project, raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (!s) return undefined;
    return project.versions.find((x) => x.ref && x.ref.toLowerCase() === s) ?? project.versions.find((x) => String(x.number) === s) ?? project.versions.find((x) => x.legacy != null && String(x.legacy) === s);
  }
  logOpen(project, user, versionNumber) {
    const v = this.findVersion(project, versionNumber);
    this.opens.push({ at: Date.now(), user: user?.u ?? null, projectId: project.projectId, task: v?.taskId ?? null });
    if (this.opens.length > 500) this.opens.splice(0, this.opens.length - 500);
  }
  // true: handled here.
  previewRequest(req, res) {
    const t = this.previewTarget(req);
    if (!t) return false;
    const { m, project, routes } = t;
    const switcherHost = `${project.label}.${routes.domain}`;
    const text = (code, body, type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type, 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' }); res.end(body); };
    const url = new URL(req.url, 'http://x');
    // A fresh signed link: trade it for the 8-hour cookie on the whole preview domain, drop the token from the address.
    const fresh = url.searchParams.get('op_token');
    const claims = fresh && verifyPreviewToken(this.key, fresh);
    if (fresh && claims && claims.m === this.cfg.machineId && claims.p === project.projectId) {
      const session = signPreviewToken(this.key, { ...claims, exp: Date.now() + PREVIEW_COOKIE_S * 1000 });
      url.searchParams.delete('op_token');
      res.writeHead(302, { 'Set-Cookie': `${PREVIEW_COOKIE}=${encodeURIComponent(session)}; Domain=${routes.domain}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${PREVIEW_COOKIE_S}`, Location: url.pathname + url.search, 'Cache-Control': 'no-store' });
      return void res.end(), true;
    }
    const user = this.previewUser(req, t);
    if (!user) {
      // No cookie: OpenPocket signs the user in (project access, viewer and above) and sends them back with a link.
      if (routes.opener && m.kind === 'switcher' && req.method === 'GET' && url.pathname === '/') {
        const back = new URLSearchParams();
        for (const k of ['task', 'path']) if (url.searchParams.get(k)) back.set(k, url.searchParams.get(k));
        res.writeHead(302, { Location: `${routes.opener}/api/projects/${project.projectId}/preview-open${back.size ? `?${back}` : ''}`, 'Cache-Control': 'no-store' });
        return void res.end(), true;
      }
      return text(401, 'Open this from OpenPocket.'), true;
    }
    if (m.kind === 'switcher') {
      if (url.pathname === '/__op/state') return text(200, JSON.stringify({ versions: switcherState(project, this.slots.slots, routes.domain) }), 'application/json'), true;
      if (url.pathname === '/__op/open' && req.method === 'POST') {
        const n = url.searchParams.get('task');
        const v = this.findVersion(project, n);
        if (!v) return text(404, 'No such version.'), true;
        this.slots.ask(project, v, url.searchParams.get('retry') === '1');
        this.logOpen(project, user, n);
        return text(204, ''), true;
      }
      if (url.pathname === '/') {
        const n = url.searchParams.get('task');
        if (n) this.logOpen(project, user, n);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': `frame-ancestors 'none'; frame-src https://*.${routes.domain}`, 'Referrer-Policy': 'no-referrer' });
        return void res.end(switcherHtml({ label: project.label })), true;
      }
      return text(404, 'Not found.'), true;
    }
    const entry = [...this.slots.slots].find(([, s]) => s.projectId === project.projectId && s.number === m.number);
    if (!entry) return text(404, 'No such version.'), true;
    const [taskId, slot] = entry;
    if (slot.state !== 'warm') return text(503, startingHtml(m.number), 'text/html'), true;
    this.slots.touch(taskId);
    const headers = { ...req.headers, host: `127.0.0.1:${slot.port}`, cookie: stripPreviewCookie(req.headers.cookie) };
    if (!headers.cookie) delete headers.cookie;
    const up = httpRequest({ host: '127.0.0.1', port: slot.port, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode ?? 502, previewHeaders(r.headers, { switcherHost, openpocketUrl: this.cfg.url })); r.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('The app is not answering yet.'); });
    req.pipe(up);
    return true;
  }
  previewUpgrade(req, socket, head) {
    const t = this.previewTarget(req);
    if (!t) return false;
    const entry = t.m.kind === 'version' && this.previewUser(req, t) && [...this.slots.slots].find(([, s]) => s.projectId === t.project.projectId && s.number === t.m.number && s.state === 'warm');
    if (!entry) return socket.destroy(), true;
    const slot = entry[1];
    const up = connect(slot.port, '127.0.0.1', () => {
      const h = { ...req.headers, host: `127.0.0.1:${slot.port}`, cookie: stripPreviewCookie(req.headers.cookie) };
      if (!h.cookie) delete h.cookie;
      up.write([`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(h).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n'));
      if (head?.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
    return true;
  }

  // ---- the auth proxy in front of the dev servers: only a signed OpenPocket link gets in ----
  startProxy() {
    if (this.proxy) return;
    const allowed = (req) => {
      const url = new URL(req.url, 'http://x');
      const q = url.searchParams.get('op_token');
      const cookie = /(?:^|;\s*)op_live=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      const claims = (q && verifyToken(this.key, q)) || (cookie && verifyToken(this.key, decodeURIComponent(cookie)));
      if (!claims || claims.m !== this.cfg.machineId) return null;
      const p = this.previews.get(claims.t);
      return p && p.state === 'up' ? { claims, port: p.port, fresh: !!q, url } : null;
    };
    this.proxy = createServer((req, res) => {
      if (this.previewRequest(req, res)) return;
      const a = allowed(req);
      if (!a) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return void res.end('Open this from the task in OpenPocket (Live preview).'); }
      if (a.fresh) {
        // Trade the short link for a session cookie, then drop the token from the address.
        const session = signToken(this.key, { m: a.claims.m, t: a.claims.t, exp: Date.now() + 8 * 3600_000 });
        a.url.searchParams.delete('op_token');
        res.writeHead(302, { 'Set-Cookie': `op_live=${encodeURIComponent(session)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800`, Location: a.url.pathname + a.url.search });
        return void res.end();
      }
      this.previews.get(a.claims.t).lastUse = Date.now();
      const up = httpRequest({ host: '127.0.0.1', port: a.port, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${a.port}` } }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
      up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('The app is not answering yet.'); });
      req.pipe(up);
    });
    // Hot reload runs over a WebSocket: same check, then the raw sockets are joined.
    this.proxy.on('upgrade', (req, socket, head) => {
      if (this.previewUpgrade(req, socket, head)) return;
      const a = allowed(req);
      if (!a || a.fresh) return void socket.destroy();
      const up = connect(a.port, '127.0.0.1', () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries({ ...req.headers, host: `127.0.0.1:${a.port}` }).map(([k, v]) => `${k}: ${v}`), '', ''];
        up.write(lines.join('\r\n'));
        if (head?.length) up.write(head);
        socket.pipe(up).pipe(socket);
      });
      up.on('error', () => socket.destroy());
      socket.on('error', () => up.destroy());
    });
    this.proxy.listen(PROXY_PORT, '127.0.0.1');
    this.proxy.on('error', (err) => log('proxy:', err.message));
  }

  // ---- dev servers (one per task, in its worktree) ----
  async startPreview(taskId, dir) {
    if (!this.settings.allowApp || !(existsSync(join(dir, 'package.json')) || existsSync(join(dir, START_SCRIPT)))) return;
    const old = this.previews.get(taskId);
    if (old?.proc && old.state !== 'down') { old.lastUse = Date.now(); return; }
    const port = 43000 + (taskId % 1000);
    let cmd;
    try { cmd = startCommand(dir, port); }
    catch (err) { this.previews.set(taskId, { state: 'down', reason: err.message, port, lastUse: Date.now() }); return; }
    const p = { state: 'starting', reason: null, port, lastUse: Date.now(), proc: null };
    this.previews.set(taskId, p);
    p.proc = spawn(cmd.cmd, cmd.args, { cwd: dir, env: { ...process.env, ...cmd.env }, stdio: 'ignore' });
    p.proc.on('exit', () => { p.state = 'down'; p.reason = 'The dev server stopped.'; });
    for (let i = 0; i < 60 && p.state === 'starting'; i++) {
      await sleep(1000);
      if (await portOpen(port)) p.state = 'up';
    }
    if (p.state === 'starting') { p.state = 'down'; p.reason = 'The dev server did not start in a minute.'; p.proc.kill(); }
  }
  // A dev server nobody opened for 2 hours stops, so a forgotten task does not keep a machine busy.
  sweepPreviews() {
    for (const [id, p] of this.previews) if (Date.now() - p.lastUse > 2 * 3600_000) { p.proc?.kill(); this.previews.delete(id); }
  }

  // ---- pull loop ----
  async pull() {
    while (!this.stopped) {
      if (this.disabled || this.jobs.size >= this.capacity) { await sleep(3000); continue; }
      try {
        this.pullAbort = new AbortController();
        const r = await this.api.call('/next', { signal: this.pullAbort.signal });
        this.pullAbort = null;
        // The hold is taken the moment a job arrives, before anything is awaited (runJob does it first thing).
        if (r?.job) void this.runJob(r.job);
      } catch (err) {
        this.pullAbort = null;
        if (err.status === 401) { log('The credential was refused. Pair again from the Machines page.'); process.exit(1); }
        log('pull:', err.message);
        await sleep(5000);
      }
    }
  }

  async loop() {
    log(`OpenPocket agent ${VERSION} for ${this.cfg.name} at ${this.cfg.url}`);
    // After a restart: reapply "Keep available" from the last known settings right away, before the network is even up.
    const stale = killStaleAwake();
    if (stale) log(`Stopped a leftover keep-awake process (${stale}) from an earlier start.`);
    this.syncAwake();
    // Salvage first (it reads the slots), then the old per-task folders go, then the slots are tidied.
    this.salvageAfterRestart().catch((err) => log('salvage:', err.message)).then(() => this.removeLegacyWorktrees()).catch((err) => log('old worktrees:', err.message)).then(() => this.tidySlots()).catch((err) => log('slots:', err.message));
    setInterval(() => { this.tidySlots().catch((err) => log('slots:', err.message)); }, 10 * 60 * 1000).unref();
    const beat = async () => { try { await this.heartbeat(); } catch (err) { log('heartbeat:', err.message); } };
    // OP #679: databases of versions that are gone are dropped; those of versions still here stay (a restart keeps the data).
    this.localDb.dropOrphans().then((gone) => { if (gone.length) log(`Dropped ${gone.length} preview database(s) of versions that no longer exist.`); }).catch((err) => log('preview databases:', err.message));
    setInterval(() => { this.localDb.idleStop(this.slots.localDbInUse()).then((stopped) => { if (stopped) log('The preview Postgres server was idle for 2 hours and is stopped.'); }).catch(() => undefined); }, 5 * 60 * 1000).unref();
    // A fresh update is confirmed by the first heartbeat that gets through; the watcher started by the old version rolls back otherwise.
    const mark = readUpdateMark();
    if (mark && mark.to === VERSION) writeUpdateMark({ ...mark, pid: process.pid });
    try { await this.heartbeat(); confirmUpdate(); } catch (err) { log('heartbeat:', err.message); }
    setInterval(beat, 15000);
    // Wake detection: a 5 s timer that fires 30 s or more late means the machine slept. The connections are dead, so drop
    // the waiting call, beat at once and renew every lease before the server gives the run away.
    let lastTick = Date.now();
    setInterval(() => {
      const now = Date.now();
      if (wokeUp(lastTick, now, 5000)) { log('The machine woke from sleep: reconnecting.'); this.afterWake(beat); }
      lastTick = now;
    }, 5000).unref();
    setInterval(() => { this.cleanOld().catch((err) => log('cleanup:', err.message)); }, 6 * 3600 * 1000).unref();
    setTimeout(() => { this.cleanOld().catch((err) => log('cleanup:', err.message)); }, 60_000).unref();
    const update = async () => {
      if (this.jobs.size > 0) return;
      try { const v = await selfUpdate(this.cfg.url); if (v) { log(`Updated to ${v} from ${this.cfg.url}; handing over.`); handOver(v); } } catch (err) { log('update check:', err.message); }
    };
    setTimeout(update, 30000).unref();
    setInterval(update, 30 * 60 * 1000).unref();
    await this.pull();
  }

  afterWake(beat) {
    this.pullAbort?.abort();
    void beat();
    for (const state of this.jobs.values()) state.renewNow?.();
  }

  // Removes coding worktrees (with their node_modules copy) and run folders nobody used for a while. Never a running job's.
  async cleanOld(now = Date.now()) {
    const entries = (dir) => { try { return readdirSync(dir).map((n) => { const path = join(dir, n); return { path, mtimeMs: statSync(path).mtimeMs }; }); } catch { return []; } };
    const busyDirs = new Set(), busyRuns = new Set([...this.jobs.keys()].map((id) => join(RUNS, String(id))));
    busyRuns.add(CURRENT);
    for (const j of this.jobs.values()) busyDirs.add(j.dir);
    const repos = entries(join(HOME, 'work'));
    for (const repo of repos) {
      for (const dir of staleEntries(entries(repo.path), now, WORKTREE_KEEP_DAYS, busyDirs)) {
        const mirror = join(HOME, 'mirrors', `${basename(repo.path)}.git`);
        if (existsSync(mirror)) await this.git(mirror, ['worktree', 'remove', '--force', dir]).catch(() => null);
        rmSync(dir, { recursive: true, force: true });
        log(`Removed the old worktree ${dir}.`);
      }
    }
    for (const run of staleEntries(entries(RUNS), now, RUN_KEEP_DAYS, busyRuns)) rmSync(run, { recursive: true, force: true });
    for (const m of entries(join(HOME, 'mirrors')).map((e) => basename(e.path)).filter((n) => n.endsWith('.git'))) await this.git(join(HOME, 'mirrors', m), ['worktree', 'prune']).catch(() => null);
  }

  // ---- one job ----
  async runJob(job) {
    const p = job.payload;
    const post = (what, body) => this.api.call(`/jobs/${job.id}/${what}`, { method: 'POST', body }).catch((err) => log(`${what}:`, err.message));
    const ac = new AbortController();
    const logFile = join(RUNS, String(job.id), 'run.log');
    const runLog = new RunLog(logFile, (b) => this.api.call(`/jobs/${job.id}/log`, { method: 'POST', body: b }));
    const state = { taskId: job.taskId, title: p.title, repo: p.repo, branch: p.branch, startedAt: new Date().toISOString(), phase: 'prepare', logFile, abort: (why) => { state.why = why; runLog.line(`Stopping: ${why}`); ac.abort(); }, renewNow: () => renewOnce() };
    const phase = (name, title) => { state.phase = name; runLog.setPhase(name, title); this.writeCurrent(); };
    this.jobs.set(job.id, state);
    this.writeCurrent();
    this.syncAwake();
    log(`job ${job.id}: task #${job.taskId} ${p.title ?? ''} — log: ${logFile}`);
    runLog.line(`OpenPocket #${job.taskId}: ${p.title ?? ''}`);
    runLog.line(`Run ${job.id} on ${this.cfg.name}, ${p.repo} branch ${p.branch}, ${job.op === 'continue' ? 'follow-up' : 'first run'}`);
    // Said at once, so the task shows the run before the workspace is ready.
    await post('progress', { kind: 'start', runId: String(job.id), description: `Run started on ${this.cfg.name}` });
    let pushed = false;
    const renewOnce = () => { this.api.call(`/jobs/${job.id}/renew`, { method: 'POST', body: { pushed } }).then((r) => { if (r?.cancel) state.abort('stopped from OpenPocket'); }, (err) => { if (err.status === 409) state.abort('the lease is gone'); }); };
    const renew = setInterval(renewOnce, renewEvery(job.leaseSeconds));
    const result = { outcome: 'failure', summary: '', finalAnswer: '', syncStatus: '', syncNote: '', syncRisky: false, syncFiles: [], pushError: '' };
    let usage = null, grokUsage = null, claudeRun = null, workspace = null;
    try {
      phase('prepare', 'Get the code');
      const w = await this.prepareWorkspace(job, ac.signal, runLog, () => phase('install', 'Install dependencies'));
      workspace = w;
      state.dir = w.dir;
      void this.startPreview(job.taskId, w.dir);
      const onProgress = (e) => post('progress', { runId: String(job.id), ...e });
      let run = null;
      // A Grok round (OP #535): opencode first; if it cannot run or fails, Claude Code does the round and the report says why.
      if (p.coder === 'grok') {
        phase('session', 'Run Grok');
        const g = await this.runGrok(job, w, ac.signal, onProgress, runLog);
        if (g.usage.input_tokens || g.usage.output_tokens) grokUsage = { kind: g.ok ? 'session' : 'attempt', coder: 'grok', model: g.model, inputTokens: g.usage.input_tokens, outputTokens: g.usage.output_tokens, cacheReadTokens: g.usage.cache_read_input_tokens, cacheWriteTokens: g.usage.cache_creation_input_tokens, costUsd: g.cost, durationMs: g.durationMs, turns: g.turns };
        if (g.ok) { run = { ok: true, text: g.text, usage: null }; Object.assign(result, { coder: 'grok', coderModel: g.model, coderFallback: '' }); }
        else if (!ac.signal.aborted) { runLog.line(`Grok did not finish (${g.why}); Claude Code does this round`); Object.assign(result, { coderFallback: g.why }); }
      }
      if (!run && !ac.signal.aborted) {
        phase('session', 'Run Claude Code');
        run = await this.runClaude(job, w, ac.signal, onProgress, runLog);
        result.coder = 'claude';
        result.coderModel = run.model ?? '';
        if (run.session) result.session = run.session;
      }
      run ??= { ok: false, text: '', usage: null };
      result.outcome = run.ok ? 'success' : ac.signal.aborted ? 'cancelled' : 'failure';
      result.finalAnswer = run.text.slice(0, 60000);
      usage = run.usage;
      claudeRun = run;
      result.summary = existsSync(w.prFile) ? readFileSync(w.prFile, 'utf8').slice(0, 60000) : '';
      if (!run.ok) runLog.line(`ERROR: ${ac.signal.aborted ? `stopped (${state.why ?? 'stopped'})` : (run.text || 'the Claude Code session failed').split('\n').slice(-3).join(' ').slice(0, 500)}`);
      if (run.ok) { phase('sync', 'Sync with main'); Object.assign(result, await this.syncWithMain(job, w, runLog)); }
      phase('push', 'Push the branch');
      const push = await this.push(job, w);
      runLog.line(push.pushed ? `Pushed ${p.branch}` : push.error ? `ERROR: the push failed: ${tailText(push.error, 1500)}` : 'Nothing new to push');
      pushed = push.pushed;
      result.pushError = push.error;
      result.pushed = push.pushed;
      if (push.pushed) await this.api.call(`/jobs/${job.id}/renew`, { method: 'POST', body: { pushed: true } }).catch(() => null);
      if (push.pushed && existsSync(join(w.dir, '.openpocket', 'preview.sh'))) { phase('preview', 'Build the preview'); await this.hostedPreview(job, w, post, runLog); }
    } catch (err) {
      result.pushError ||= '';
      result.summary ||= `The run on ${this.cfg.name} failed: ${err.message}`.slice(0, 2000);
      result.outcome = ac.signal.aborted ? 'cancelled' : 'failure';
      runLog.line(`ERROR: ${err.message}`);
      if (err.stderr || err.stdout) runLog.line(tailText(`${err.stdout ?? ''}\n${err.stderr ?? ''}`, 4000));
      log(`job ${job.id} failed:`, err.message);
    } finally {
      clearInterval(renew);
      phase('done', `Run ended: ${result.outcome}`);
      await runLog.close();
      await post('progress', { kind: 'stop', runId: String(job.id), description: `Run ended (${result.outcome})` });
      const entries = [
        ...(usage ? [{ kind: 'session', coder: 'claude', model: claudeRun?.model ?? null, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: usage.cache_read_input_tokens, cacheWriteTokens: usage.cache_creation_input_tokens, costUsd: claudeRun?.cost ?? null, durationMs: claudeRun?.durationMs ?? null, turns: claudeRun?.turns ?? null }] : []),
        ...(grokUsage ? [grokUsage] : []),
      ];
      await post('result', { ...result, pushed, usage: entries.length ? entries : undefined, runUrl: `${this.cfg.url}/?task=${job.taskId}` });
      this.jobs.delete(job.id);
      if (workspace) { this.busySlots.delete(slotKey(workspace.slot.repo, workspace.slot.n)); this.tidySlots().catch((err) => log('slots:', err.message)); }
      this.writeCurrent();
      this.syncAwake();
    }
  }

  // A bare mirror is addressed with GIT_DIR, so a strict safe.bareRepository setting on the machine does not matter.
  async git(dir, args, opts = {}) { return (await execFileP('git', args, { cwd: dir, maxBuffer: 64 * 1024 * 1024, env: gitEnv(dir), ...opts })).stdout.trim(); }
  // Worktrees share the mirror's config file, so two git commands at once can find `config.lock` taken
  // ("unable to write upstream branch configuration"). Writers of that file retry a few times.
  async gitRetry(dir, args, opts = {}) {
    for (let i = 0; ; i++) {
      try { return await this.git(dir, args, opts); }
      catch (err) {
        if (i >= 4 || !isConfigLockError(err)) throw err;
        await new Promise((r) => setTimeout(r, 300 * (i + 1) + Math.random() * 300));
      }
    }
  }
  // `git fetch origin --prune` on a mirror, retried when another fetch moved a ref meanwhile.
  async fetchMirror(mirror) {
    for (let i = 0; ; i++) {
      try { return await this.git(mirror, ['fetch', 'origin', '--prune']); }
      catch (err) {
        if (i >= 4 || !(isRefLockError(err) || isConfigLockError(err))) throw err;
        await new Promise((r) => setTimeout(r, 400 * (i + 1) + Math.random() * 400));
      }
    }
  }

  // Bare mirror per project, one worktree per task, never the user's own folder.
  async prepareWorkspace(job, signal, runLog = null, onInstall = () => {}) {
    const p = job.payload;
    const say = (t) => runLog?.line(t);
    const mirror = mirrorDir(p.repo);
    mkdirSync(dirname(mirror), { recursive: true });
    say(existsSync(mirror) ? `Fetching ${p.repo}` : `Cloning ${p.repo} (first run of this project here)`);
    if (!existsSync(mirror)) {
      // The machine's own git credentials: https first (credential helper / gh), ssh as the fallback.
      try { await execFileP('git', ['clone', '--bare', `https://github.com/${p.repo}.git`, mirror], { signal }); }
      catch { rmSync(mirror, { recursive: true, force: true }); await execFileP('git', ['clone', '--bare', `git@github.com:${p.repo}.git`, mirror], { signal }); }
      await this.git(mirror, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
    }
    await this.fetchMirror(mirror);
    // OP #720: a warm slot, reused. The one this task used last, else a free one, else a new one.
    const markers = readSlotMarkers(p.repo);
    const pick = pickTaskSlot(markers.map((m) => ({ n: m.n, taskId: m.taskId, usedAt: m.usedAt, busy: this.slotBusy(m) })), job.taskId);
    const dir = slotDir(p.repo, pick.n);
    const key = slotKey(p.repo, pick.n);
    this.busySlots.add(key);
    try {
      const marker = markers.find((m) => m.n === pick.n) ?? { repo: p.repo, n: pick.n, taskId: null, usedAt: 0, installedFor: null, depsOk: false, clean: false, bytes: 0 };
      pick.prevTaskId = marker.taskId;
      marker.taskId = job.taskId; marker.usedAt = Date.now(); marker.clean = false;
      writeSlotMarker(marker);
      return await this.fillSlot(job, signal, runLog, onInstall, { p, say, mirror, dir, marker, pick });
    } catch (err) { this.busySlots.delete(key); throw err; }
  }

  async fillSlot(job, signal, runLog, onInstall, { p, say, mirror, dir, marker, pick }) {
    if (existsSync(dir) && !(await checkoutIsValid(dir, (d, a) => this.git(d, a)))) { say(`Slot ${pick.n} is not a working checkout; making it again`); rmSync(dir, { recursive: true, force: true }); await this.git(mirror, ['worktree', 'prune']).catch(() => null); marker.installedFor = null; marker.depsOk = false; }
    const baseRef = async () => (p.base && (await this.git(mirror, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${p.base}`]).catch(() => '')) ? p.base : p.defaultBranch);
    const onBranch = (await this.git(mirror, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${p.branch}`]).catch(() => '')) !== '';
    if (!existsSync(dir)) {
      mkdirSync(dirname(dir), { recursive: true });
      await this.gitRetry(mirror, ['worktree', 'add', '--detach', dir, onBranch ? `origin/${p.branch}` : `origin/${await baseRef()}`]);
    } else {
      // Whatever the last run left behind: unfinished merges, stray files. Uncommitted work is committed first, never thrown away.
      await this.cleanSlot({ ...marker, taskId: pick.prevTaskId ?? null });
    }
    // A branch that already exists here (an earlier run that did not push) is continued; else it starts from the base.
    const localBranch = (await this.git(mirror, ['rev-parse', '--verify', '--quiet', `refs/heads/${p.branch}`]).catch(() => '')) !== '';
    if (localBranch) {
      await this.git(dir, ['checkout', '-f', p.branch]);
      // A follow-up continues from what the first run pushed.
      if (onBranch) await this.git(dir, ['merge', '--ff-only', `origin/${p.branch}`]).catch(() => null);
    } else {
      await this.gitRetry(mirror, ['worktree', 'prune']).catch(() => null);
      await this.git(dir, ['checkout', '-f', '--no-track', '-B', p.branch, onBranch ? `origin/${p.branch}` : `origin/${await baseRef()}`]);
    }
    await this.git(dir, ['config', 'user.name']).catch(() => this.git(dir, ['config', 'user.name', 'OpenPocket']));
    await this.git(dir, ['config', 'user.email']).catch(() => this.git(dir, ['config', 'user.email', 'openpocket@users.noreply.github.com']));
    const startBranchHead = await this.git(dir, ['rev-parse', 'HEAD']);
    // Bring in the latest default branch; a conflict stays in the tree for the session to resolve first.
    say(`Worktree ${dir} on ${p.branch} at ${startBranchHead.slice(0, 7)}; merging the latest ${p.defaultBranch}`);
    let conflict = false;
    await this.git(dir, ['merge', '--no-edit', '-m', `OpenPocket #${p.taskId}: merge ${p.defaultBranch} into ${p.branch}`, `origin/${p.defaultBranch}`]).catch(async () => {
      conflict = !!(await this.git(dir, ['diff', '--name-only', '--diff-filter=U']).catch(() => ''));
      if (!conflict) await this.git(dir, ['merge', '--abort']).catch(() => null);
    });
    if (conflict) say(`Merging ${p.defaultBranch} conflicts; the session resolves it first`);
    const mergeStart = await this.git(dir, ['rev-parse', 'HEAD']);
    onInstall();
    await this.installDeps(p.repo, dir, signal, say, marker);
    const runDir = join(HOME, 'runs', String(job.id));
    mkdirSync(runDir, { recursive: true });
    const briefFile = join(runDir, 'openpocket-brief.md');
    writeFileSync(briefFile, `${p.brief}\n`);
    return { dir, mirror, runDir, briefFile, prFile: join(runDir, 'openpocket-pr.md'), startBranchHead, mergeStart, conflict, slot: { repo: p.repo, n: pick.n } };
  }

  // Dependencies stay in the slot. Install again only when the hash of the lockfile (or the declared key files) differs from the one
  // they were installed for. npm, pnpm and yarn are automatic; any other stack declares `warm.install` in .openpocket/project.json.
  async installDeps(repo, dir, signal, say = () => {}, marker = null) {
    const decl = readDeclaration(dir);
    const lock = AUTO_LOCKFILES.find((f) => existsSync(join(dir, f))) ?? null;
    const auto = !decl.install && lock && existsSync(join(dir, 'package.json'));
    const hash = auto || decl.install ? dependencyHash(dir, decl) : null;
    const cmd = auto || decl.install ? installCommandFor(decl, lock) : null;
    if (!cmd || hash === null) return say('No lockfile and nothing declared in .openpocket/project.json "warm": nothing to install');
    const kept = marker?.installedFor ?? null;
    const there = auto ? existsSync(join(dir, 'node_modules')) : true;
    if (!needsInstall(kept, hash) && there) { if (marker) { marker.depsOk = true; writeSlotMarker(marker); } return say('Dependencies are current in this slot (lockfile unchanged)'); }
    // The old per-project snapshot (before slots) seeds a slot once; it is never written again.
    const snap = join(HOME, 'cache', safeName(repo), 'node_modules');
    const stamp = join(HOME, 'cache', safeName(repo), 'lock.sha');
    if (auto && !existsSync(join(dir, 'node_modules')) && existsSync(snap) && existsSync(stamp) && readFileSync(stamp, 'utf8') === sha(readFileSync(join(dir, lock)))) {
      say('Seeding this slot from the old warm node_modules (lockfile unchanged)');
      await cp(snap, join(dir, 'node_modules'), { recursive: true, verbatimSymlinks: true });
    } else {
      say(`$ ${cmd}`);
      const out = await execFileP('sh', ['-c', cmd], { cwd: dir, signal, maxBuffer: 64 * 1024 * 1024 });
      say(tailText(`${out.stdout}\n${out.stderr}`, 3000));
    }
    if (marker) { marker.installedFor = hash; marker.depsOk = true; writeSlotMarker(marker); }
  }

  // ---- slots: hand-back, cleanup, eviction, report (OP #720) ----
  slotBusy(m) {
    if (this.busySlots.has(slotKey(m.repo, m.n))) return true;
    // A dev server started for the task keeps its slot until it stops (the owner may still be looking at it).
    const pv = m.taskId !== null ? this.previews.get(m.taskId) : null;
    return !!(pv?.proc && pv.state !== 'down');
  }
  // Reset to a clean tree: finish or abort what was open, keep uncommitted work as a commit, drop stray files, keep installed dependencies.
  async cleanSlot(m) {
    const dir = slotDir(m.repo, m.n);
    if (!existsSync(dir)) return;
    for (const a of [['merge', '--abort'], ['rebase', '--abort'], ['cherry-pick', '--abort']]) await this.git(dir, a).catch(() => null);
    const branch = await this.git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '');
    if (branch && (await this.git(dir, ['status', '--porcelain']).catch(() => ''))) {
      try { await this.git(dir, ['add', '-A']); await this.git(dir, ['commit', '-m', `OpenPocket${m.taskId ? ` #${m.taskId}` : ''}: uncommitted work`]); } catch { /* falls through to the reset below */ }
    }
    await this.git(dir, ['reset', '--hard']).catch(() => null);
    await this.git(dir, cleanArgs(readDeclaration(dir))).catch(() => null);
    // Detached: the branch is free for the next task, and what was committed stays on the branch in the mirror.
    await this.git(dir, ['checkout', '-f', '--detach']).catch(() => null);
  }
  async removeSlot(repo, n) {
    const dir = slotDir(repo, n);
    const mirror = mirrorDir(repo);
    if (existsSync(mirror)) await this.git(mirror, ['worktree', 'remove', '--force', dir]).catch(() => null);
    rmSync(dir, { recursive: true, force: true });
    rmSync(join(slotsRoot(repo), `${n}.json`), { force: true });
    if (existsSync(mirror)) await this.git(mirror, ['worktree', 'prune']).catch(() => null);
  }
  async dirBytes(dir) {
    try { return Number((await execFileP('du', ['-sk', dir])).stdout.split(/\s/)[0]) * 1024 || 0; } catch { return 0; }
  }
  // Called when a run hands its slot back, at start and every 10 minutes: clean the free ones, then evict by the shared rules.
  async tidySlots(now = Date.now()) {
    if (this.tidying) return;
    this.tidying = true;
    try {
      const root = join(HOME, 'slots');
      if (!existsSync(root)) return;
      const repos = new Set();
      const all = [];
      for (const f of readdirSync(root)) for (const m of readSlotMarkers(unsafeRepo(f, root))) { repos.add(m.repo); all.push(m); }
      const managed = [];
      for (const m of all) {
        const busy = this.slotBusy(m);
        if (!busy && (!m.clean || !m.bytes)) { if (!m.clean) await this.cleanSlot(m); m.clean = true; m.bytes = await this.dirBytes(slotDir(m.repo, m.n)); writeSlotMarker(m); }
        managed.push({ kind: 'task', project: m.repo, id: String(m.n), busy, usedAt: m.usedAt, bytes: m.bytes });
      }
      // Preview worktrees count against the same disk budget; they are stopped and removed by the preview host's own rules.
      const pv = join(HOME, 'preview');
      if (existsSync(pv)) for (const r of readdirSync(pv)) { const d = join(pv, r); try { for (const v of readdirSync(d)) { if (v.endsWith('.log')) continue; managed.push({ kind: 'preview', project: r, id: v, busy: true, usedAt: now, bytes: await this.dirBytes(join(d, v)) }); } } catch { /* not a folder */ } }
      for (const e of chooseSlotEvictions(managed, this.slotSettings, now)) {
        if (e.kind !== 'task') continue;
        const repo = all.find((m) => safeName(m.repo) === safeName(e.project))?.repo ?? e.project;
        log(`Removing slot ${e.id} of ${repo} (${e.why})`);
        await this.removeSlot(repo, Number(e.id));
      }
      // The old per-project snapshot is not needed once a slot has its own dependencies.
      for (const r of repos) if (readSlotMarkers(r).some((m) => m.depsOk)) rmSync(join(HOME, 'cache', safeName(r)), { recursive: true, force: true });
    } finally { this.tidying = false; }
  }
  // Per project: what the machine holds, for placement (slots.ts warmState).
  warmReport() {
    const out = {};
    try {
      const root = join(HOME, 'slots');
      if (!existsSync(root)) return out;
      for (const f of readdirSync(root)) {
        const ms = readSlotMarkers(unsafeRepo(f, root));
        if (!ms.length) continue;
        const newest = [...ms].sort((a, b) => b.usedAt - a.usedAt)[0];
        out[newest.repo] = { slots: ms.length, usedAt: newest.usedAt || null, depsOk: newest.depsOk, bytes: ms.reduce((n, x) => n + x.bytes, 0) };
      }
    } catch { /* a report is never worth a failed heartbeat */ }
    return out;
  }
  // The folders `work/<repo>/<task>` of before slots: removed when nothing is lost (clean, everything pushed).
  async removeLegacyWorktrees() {
    const root = join(HOME, 'work');
    if (!existsSync(root)) return;
    for (const r of readdirSync(root)) {
      const d = join(root, r);
      let tasks = [];
      try { tasks = readdirSync(d); } catch { continue; }
      let left = tasks.length;
      for (const t of tasks) {
        const dir = join(d, t);
        try {
          const branch = await this.git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '');
          const dirty = !!(await this.git(dir, ['status', '--porcelain']).catch(() => 'x'));
          // Nothing is lost when some branch on GitHub already contains HEAD.
          const onGithub = (await this.git(dir, ['branch', '-r', '--contains', 'HEAD']).catch(() => '')) !== '';
          if (dirty || !onGithub) { log(`Old worktree ${dir} has work that is not pushed; kept.`); continue; }
          const common = await this.git(dir, ['rev-parse', '--git-common-dir']).catch(() => '');
          if (common) await this.git(resolvePath(dir, common), ['worktree', 'remove', '--force', dir]).catch(() => null);
          rmSync(dir, { recursive: true, force: true });
          if (common) await this.git(resolvePath(dir, common), ['worktree', 'prune']).catch(() => null);
          left -= 1;
        } catch (err) { log(`old worktree ${dir}:`, String(err.message).slice(0, 160)); }
      }
      if (left <= 0) rmSync(d, { recursive: true, force: true });
    }
  }
  // Claude Code headless with the machine's own login. Reports progress per tool call.
  // OP #721: the feature's session is resumed when the job says so (one session per feature, size is the only reset). A resume the
  // CLI refuses runs once more fresh, with the seed; the result says which session ran and how big its context is.
  async runClaude(job, w, signal, onProgress, runLog = null) {
    const want = sessionMode(job.payload);
    let mode = want.mode, id = want.id, compacted = false, note = '';
    if (mode === 'compact') {
      runLog?.line('Feature session is large: compacting it first');
      const c = await this.claudeOnce(job, w, signal, null, '/compact', id, null);
      if (c.ok && !c.noSession) { compacted = true; id = c.sessionId || id; mode = 'resume'; }
      else { note = 'compact failed, fresh session'; runLog?.line(`Compacting did not work (${c.text.slice(0, 120)}); starting a fresh session`); mode = 'fresh'; id = null; }
    }
    const resuming = mode === 'resume' && !!id;
    let run = await this.claudeOnce(job, w, signal, onProgress, buildPrompt({ payload: job.payload }, w.briefFile, w.prFile, w.conflict, resuming ? 'resume' : 'fresh'), resuming ? id : null, runLog);
    let resumed = resuming;
    if (resuming && run.noSession && !signal.aborted) {
      runLog?.line('The feature session could not be resumed; this task starts a fresh one');
      note = 'resume failed, fresh session';
      resumed = false;
      run = await this.claudeOnce(job, w, signal, onProgress, buildPrompt({ payload: job.payload }, w.briefFile, w.prFile, w.conflict, 'fresh'), null, runLog);
    }
    if (mode !== 'none' && run.sessionId) run.session = { id: run.sessionId, contextTokens: run.contextTokens || 0, resumed, ...(compacted ? { compacted } : {}), ...(note ? { note } : {}) };
    return run;
  }

  claudeOnce(job, w, signal, onProgress, prompt, resumeId, runLog) {
    const tools = `Bash,Read,Write,Edit,MultiEdit,Glob,Grep,TodoWrite${job.payload.webTools ? ',WebFetch,WebSearch' : ''}`;
    // Subscription: the login on this machine, so a stray API key in the environment must not be used. Key mode only when chosen.
    const env = { ...process.env };
    if (this.authMode() !== 'api_key') delete env.ANTHROPIC_API_KEY;
    const proc = spawn(process.env.CLAUDE_BIN || 'claude', claudeArgs(prompt, tools, job.payload, resumeId), { cwd: w.dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    stopTreeOnAbort(proc, signal);
    return new Promise((resolve, reject) => {
      let buf = '', final = { ok: false, text: '', usage: null }, err = '', sessionId = null, contextTokens = 0;
      proc.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 1);
          if (runLog) for (const l of logLines(raw)) runLog.line(l);
          sessionId = sessionIdOf(raw) ?? sessionId;
          contextTokens = contextTokensOf(raw) ?? contextTokens;
          const ev = readStreamLine(raw);
          if (ev?.kind === 'tools' && onProgress) for (const t of ev.tools) void onProgress({ kind: 'tool', tool: t.tool, description: t.description });
          if (ev?.kind === 'result') final = ev;
        }
      });
      proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); runLog?.line(String(d).trimEnd()); });
      proc.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'Claude Code is not installed on this machine (npm i -g @anthropic-ai/claude-code, then claude login).' : e.message)));
      proc.on('close', () => {
        if (!final.text && err) final.text = err;
        // "No conversation found with session ID": nothing ran, the stream has no result.
        const noSession = !!resumeId && !sessionId && !final.ok && /no conversation found|session.*(not found|does not exist)/i.test(`${err}\n${final.text}`);
        resolve({ ...final, sessionId: final.sessionId || sessionId, contextTokens, noSession });
      });
    });
  }

  // Grok through opencode (OP #535), with the machine's own XAI_API_KEY. Resolves { ok, why } and never throws:
  // anything that goes wrong (no key, no opencode, an API error) means the caller runs Claude Code instead.
  runGrok(job, w, signal, onProgress, runLog = null) {
    const model = job.payload.coderModel || 'grok-code-fast-1';
    const started = Date.now();
    const done = (acc, ok, why = '') => ({ ok, why, text: acc.text, model, usage: acc.usage, cost: acc.cost || null, turns: acc.turns, durationMs: Date.now() - started });
    const acc = emptyGrokRun();
    if (!process.env.XAI_API_KEY) return Promise.resolve(done(acc, false, `no XAI_API_KEY on ${this.cfg.name}`));
    const cfgFile = join(w.runDir, 'opencode.json');
    writeFileSync(cfgFile, JSON.stringify({ $schema: 'https://opencode.ai/config.json', autoupdate: false, share: 'disabled', permission: { edit: 'allow', bash: 'allow', webfetch: job.payload.webTools ? 'allow' : 'deny' } }));
    const prompt = buildPrompt({ payload: job.payload }, w.briefFile, w.prFile, w.conflict);
    runLog?.line(`Grok session started (${model}, through opencode)`);
    const proc = spawn(process.env.OPENCODE_BIN || 'opencode', ['run', '--model', `xai/${model}`, '--format', 'json', prompt], { cwd: w.dir, env: { ...process.env, OPENCODE_CONFIG: cfgFile }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    stopTreeOnAbort(proc, signal);
    return new Promise((resolve) => {
      let buf = '', err = '';
      proc.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 1);
          const ev = readOpencodeLine(raw);
          addOpencodeEvent(acc, ev);
          if (ev?.kind === 'tools') for (const t of ev.tools) { void onProgress({ kind: 'tool', tool: t.tool, description: t.description }); runLog?.line(t.tool === 'bash' ? `$ ${t.description}` : `> ${t.tool} ${t.description}`.trimEnd()); if (ev.failed) runLog?.line(`FAILED: ${tailText(ev.output, 2000)}`); }
          if (ev?.kind === 'text') runLog?.line(`grok: ${ev.text.trim()}`);
          if (ev?.kind === 'error') runLog?.line(`ERROR: ${ev.text}`);
        }
      });
      proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
      proc.on('error', (e) => resolve(done(acc, false, e.code === 'ENOENT' ? `opencode is not installed on ${this.cfg.name} (npm i -g opencode-ai)` : e.message)));
      proc.on('close', (code) => {
        if (signal.aborted) return resolve(done(acc, false, 'stopped'));
        if (code !== 0) return resolve(done(acc, false, `opencode stopped with exit code ${code}${acc.error ? `: ${acc.error}` : err ? `: ${err.trim().split('\n').pop()}` : ''}`));
        if (acc.error) return resolve(done(acc, false, acc.error));
        runLog?.line(`Grok session finished, ${acc.turns} steps, ${Math.round((Date.now() - started) / 60000)} min`);
        resolve(done(acc, true));
      });
    });
  }

  // The shared sync-with-main script, the very one the workflow runs. Conflicts it cannot fix mechanically are dropped here (no AI hand-off on a machine yet).
  async syncWithMain(job, w, runLog = null) {
    const p = job.payload;
    const script = join(w.runDir, 'sync.sh');
    writeFileSync(script, await this.api.call('/sync-script', { text: true }));
    const outFile = join(w.runDir, 'sync.out');
    writeFileSync(outFile, '');
    try {
      const out = await execFileP('bash', [script], { cwd: w.dir, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, TASK_ID: String(p.taskId), BASE: p.defaultBranch, BRANCH: p.branch, MERGE_START: w.mergeStart, AI_RESOLVE: 'false', OP_TEMP: w.runDir, GITHUB_OUTPUT: outFile } });
      runLog?.line(tailText(`${out.stdout}\n${out.stderr}`, 4000));
    } catch (err) { log('sync script:', err.message.slice(0, 300)); runLog?.line(`The sync script stopped: ${tailText(`${err.stdout ?? ''}\n${err.stderr ?? err.message}`, 3000)}`); }
    const o = Object.fromEntries(readFileSync(outFile, 'utf8').split('\n').filter((l) => /^[a-z]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    runLog?.line(`Sync with ${p.defaultBranch}: ${o.status || 'nothing to do'}${o.note ? ` (${o.note})` : ''}`);
    return { syncStatus: o.status === 'needs_ai' ? 'failed' : (o.status ?? ''), syncNote: o.note ?? '', syncRisky: o.risky === 'true', syncFiles: (o.files ?? '').split(', ').filter(Boolean) };
  }

  // Is HEAD ahead of the branch as GitHub has it? Falls back to the run's start head when the branch is not on GitHub yet.
  async unpushedCommits(dir, branch, startHead = null) {
    const head = await this.git(dir, ['rev-parse', 'HEAD']);
    // OP #697: read GitHub's copy of the branch now; a push to HEAD:refs/heads/... never moves the tracking ref, so it can be stale.
    await this.git(dir, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]).catch(() => null);
    const remote = await this.git(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).catch(() => '');
    // Commits the remote lacks (a merge commit counts); a branch that is only behind GitHub has nothing to push.
    if (remote && head !== remote) return Number(await this.git(dir, ['rev-list', '--count', `${remote}..${head}`]).catch(() => '1')) > 0;
    return aheadOf(head, remote, startHead);
  }

  // OP #693 B: after the agent itself restarts (power loss, update, crash), runs of the previous process may have left commits
  // in their worktree that were never pushed. Push them now, without starting a session; the server re-runs the task from
  // the branch, which then has them.
  async salvageAfterRestart() {
    let prev = null;
    try { prev = JSON.parse(readFileSync(CURRENT, 'utf8')); } catch { return []; }
    if (!prev || prev.pid === process.pid || !Array.isArray(prev.runs)) return [];
    const saved = [];
    for (const r of prev.runs) {
      if (!r.repo || !r.branch || !r.taskId) continue;
      const mk = readSlotMarkers(r.repo).find((m) => m.taskId === r.taskId);
      const dir = mk ? slotDir(r.repo, mk.n) : workDir(r.repo, r.taskId);
      if (!existsSync(dir)) continue;
      try {
        if (await this.git(dir, ['status', '--porcelain']).catch(() => '')) { await this.git(dir, ['add', '-A']); await this.git(dir, ['commit', '-m', `OpenPocket #${r.taskId}: uncommitted work`]); }
        if (await this.unpushedCommits(dir, r.branch)) { await this.gitRetry(dir, ['push', '--force-with-lease', 'origin', `HEAD:refs/heads/${r.branch}`]); saved.push(r.branch); log(`Pushed commits left by the run that stopped on ${r.branch}.`); }
      } catch (err) { log(`salvage of ${r.branch}:`, String(err.message).slice(0, 200)); }
    }
    return saved;
  }

  async push(job, w) {
    const p = job.payload;
    if (await this.git(w.dir, ['status', '--porcelain']).catch(() => '')) {
      await this.git(w.dir, ['add', '-A']);
      await this.git(w.dir, ['commit', '-m', `OpenPocket #${p.taskId}: uncommitted work`]);
    }
    // OP #693 B: commits an earlier run made here but never pushed (the Mac slept or restarted) count too, so the
    // test is "ahead of the branch on GitHub", not "different from where this run started".
    if (!(await this.unpushedCommits(w.dir, p.branch, w.startBranchHead))) return { pushed: false, error: '' };
    try { await this.gitRetry(w.dir, ['push', '--force-with-lease', 'origin', `HEAD:refs/heads/${p.branch}`]); return { pushed: true, error: '' }; }
    catch (err) { return { pushed: false, error: String(err.stderr || err.message).slice(-4000) }; }
  }

  // The shareable preview is built by this machine instead of a GitHub Action when the project provides .openpocket/preview.sh
  // (it prints the preview URL as its last line). Without it, the project's own preview workflow runs as before.
  async hostedPreview(job, w, post, runLog = null) {
    const script = join(w.dir, '.openpocket', 'preview.sh');
    if (!existsSync(script)) return;
    try {
      const { stdout } = await execFileP('bash', [script], { cwd: w.dir, maxBuffer: 16 * 1024 * 1024, timeout: 20 * 60_000, env: { ...process.env, OPENPOCKET_BRANCH: job.payload.branch, OPENPOCKET_TASK: String(job.taskId) } });
      const url = stdout.trim().split('\n').pop()?.trim();
      runLog?.line(tailText(stdout, 3000));
      if (url && /^https:\/\//.test(url)) await post('preview', { url });
    } catch (err) { log('preview build failed:', err.message.slice(0, 300)); runLog?.line(`ERROR: the preview build failed: ${tailText(`${err.stdout ?? ''}\n${err.stderr ?? err.message}`, 3000)}`); }
  }
}

// "Warm" means the app answers, not only that a port is open: a dev server in front of a dead API still opens its port.
// The path is `.openpocket/project.json` "health" (default "/"); any answer below 500 is healthy (a 401 is an app that works).
export function healthPath(dir) {
  try { const h = JSON.parse(readFileSync(join(dir, '.openpocket', 'project.json'), 'utf8'))?.health; if (typeof h === 'string' && h.startsWith('/') && !h.startsWith('//')) return h; } catch { /* default */ }
  return '/';
}
export const appHealthy = (port, path = '/') => new Promise((resolve) => {
  const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', timeout: 5000, headers: { accept: 'text/html,application/json' } }, (res) => { res.resume(); resolve(res.statusCode < 500); });
  req.on('timeout', () => { req.destroy(); resolve(false); });
  req.on('error', () => resolve(false));
  req.end();
});
const portOpen = (port) => new Promise((resolve) => { const s = connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); resolve(true); }); s.on('error', () => resolve(false)); });

async function run() {
  const cfg = loadConfig();
  if (!cfg) throw new Error('Not paired yet. Use the command on the Machines page.');
  const agent = new Agent(cfg);
  process.on('SIGTERM', () => { agent.tunnelProc?.kill(); agent.releaseAwake(); for (const p of agent.previews.values()) p.proc?.kill(); agent.slots.killAll(); process.exit(0); });
  await agent.loop();
}

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

// The runs going on now, from the running agent's current.json (empty when the agent is not running).
export function currentRuns(file = CURRENT) {
  try {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    return c.pid && pidAlive(c.pid) ? c.runs ?? [] : [];
  } catch { return []; }
}

// Every run with a log on this machine, newest first.
export function pastRuns(dir = RUNS) {
  try {
    return readdirSync(dir).filter((d) => /^\d+$/.test(d) && existsSync(join(dir, d, 'run.log')))
      .map((d) => ({ jobId: Number(d), log: join(dir, d, 'run.log'), at: statSync(join(dir, d, 'run.log')).mtime }))
      .sort((a, b) => b.jobId - a.jobId);
  } catch { return []; }
}

const minutesAgo = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : `${m} min ago`; };

function status() {
  const cfg = loadConfig();
  console.log(cfg ? `Paired as "${cfg.name}" (machine ${cfg.machineId}) with ${cfg.url}` : 'Not paired.');
  const now = currentRuns();
  console.log(now.length ? `Running now (${now.length}):` : 'Nothing running now.');
  for (const r of now) console.log(`  job ${r.jobId}  task #${r.taskId} ${r.title}  ${r.phase ?? ''}, started ${minutesAgo(r.startedAt)}\n    log: ${r.log}${cfg ? `\n    live: ${cfg.url}/run-log?task=${r.taskId}&job=${r.jobId}` : ''}`);
  const past = pastRuns().filter((r) => !now.some((n) => n.jobId === r.jobId)).slice(0, 5);
  if (past.length) console.log('Earlier runs:');
  for (const r of past) console.log(`  job ${r.jobId}  ${r.at.toLocaleString()}  ${r.log}`);
  console.log(`Agent log: ${join(HOME, 'agent.log')}. Follow a run: node ${process.argv[1] ?? join(HOME, 'agent.mjs')} logs --follow`);
}

// Prints a run's log; with --follow keeps printing until the run ends (Ctrl-C to stop watching, the run goes on).
async function logs(args) {
  const want = args.job ? Number(args.job) : null;
  const now = currentRuns();
  const pick = want ?? (args.task ? now.find((r) => r.taskId === Number(args.task))?.jobId ?? null : null) ?? now.at(-1)?.jobId ?? pastRuns()[0]?.jobId ?? null;
  if (pick === null) throw new Error('No runs on this machine yet.');
  const file = join(RUNS, String(pick), 'run.log');
  if (!existsSync(file)) throw new Error(`No log for job ${pick} (${file}).`);
  let pos = 0;
  const drain = () => {
    const size = statSync(file).size;
    if (size <= pos) return;
    const fd = openSync(file, 'r');
    try { const b = Buffer.alloc(size - pos); readSync(fd, b, 0, b.length, pos); process.stdout.write(b); } finally { closeSync(fd); }
    pos = size;
  };
  drain();
  if (!args.follow) return;
  console.error(`-- following job ${pick}; Ctrl-C stops watching, not the run --`);
  while (currentRuns().some((r) => r.jobId === pick)) { await sleep(500); drain(); }
  await sleep(300); drain();
  console.error(`-- job ${pick} has ended --`);
}

export { Agent, PreviewSlots };

// The model that did the work: the one that cost most (Claude Code also lists the small model it uses on the side).
export function mainModel(usage) {
  const e = Object.entries(usage && typeof usage === 'object' ? usage : {});
  const cost = (v) => Number(v?.costUSD ?? 0) || Number(v?.outputTokens ?? 0) / 1e6;
  return e.sort((a, b) => cost(b[1]) - cost(a[1]))[0]?.[0] ?? null;
}

// The model OpenPocket chose for the job (OP #536): Sonnet unless the project or this machine picked Opus. A job queued by an
// older OpenPocket carries none, and then Sonnet is used too: never Claude Code's own default, which may be Opus.
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export function jobModel(payload) {
  const m = typeof payload?.model === 'string' ? payload.model.trim() : '';
  return /^[a-z0-9][a-z0-9.\-[\]]{1,80}$/i.test(m) ? m : DEFAULT_MODEL;
}
export function claudeArgs(prompt, tools, payload, resumeId = null) {
  return ['-p', prompt, ...(resumeId ? ['--resume', resumeId] : []), '--model', jobModel(payload), '--output-format', 'stream-json', '--verbose', '--allowedTools', tools, '--max-turns', '300'];
}

// ---- self-update (OP #524) ---------------------------------------------------------------------------------------------
// From this OpenPocket, the same URL the install uses (<url>/agent.tgz), never from npm.
export const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
// OP #724: an update is installed only when it carries an Ed25519 signature from a key listed here. The private key is kept off the
// server (docs/agent-signing.md), so a compromised OpenPocket can serve any file but cannot sign one. The signed message names the
// version and the hash of the agent file; the checksum in /agent/version comes from the same server and proves nothing.
// Public keys, base64 SPKI DER. Empty = no update is accepted until a key is set up. Rotation: add the new key, release signed by the
// old key, then drop the old one in a later release.
export const TRUSTED_KEYS = [];
export const signedMessage = (version, fileSha256) => `openpocket-agent/v1\n${version}\n${fileSha256}`;
export const keyIdOf = (spkiB64) => sha(Buffer.from(spkiB64, 'base64')).slice(0, 16);
/** doc = { version, sha256, keyId, sig } (sig base64). Returns { ok, reason }. */
export function verifyAgentSignature(fileBytes, doc, keys = TRUSTED_KEYS) {
  if (!keys.length) return { ok: false, reason: 'this agent has no signing key set up, so it cannot accept updates (see docs/agent-signing.md)' };
  if (!doc || typeof doc !== 'object' || !doc.sig || !doc.version || !doc.sha256) return { ok: false, reason: 'the update carries no signature' };
  if (sha(fileBytes) !== doc.sha256) return { ok: false, reason: 'the signature is for a different agent file' };
  const msg = Buffer.from(signedMessage(doc.version, doc.sha256));
  for (const k of keys) {
    if (doc.keyId && doc.keyId !== keyIdOf(k)) continue;
    try { if (cryptoVerify(null, msg, createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }), Buffer.from(doc.sig, 'base64'))) return { ok: true, reason: '' }; } catch { /* next key */ }
  }
  return { ok: false, reason: 'the signature is not from a trusted key' };
}
export async function selfUpdate(url, file = join(HOME, 'agent.mjs'), keys = TRUSTED_KEYS) {
  const base = url.replace(/\/$/, '');
  const info = await (await fetch(`${base}/agent/version`)).json();
  if (!info?.version || !newer(info.version, VERSION)) return null;
  if (!keys.length) throw new Error(verifyAgentSignature(Buffer.alloc(0), null, keys).reason);
  const res = await fetch(`${base}/agent.tgz`);
  if (!res.ok) throw new Error(`agent.tgz: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const tmp = mkdtempSync(join(tmpdir(), 'openpocket-agent-'));
  try {
    writeFileSync(join(tmp, 'agent.tgz'), buf);
    await execFileP('tar', ['-xzf', 'agent.tgz', '-C', tmp, 'package/openpocket-agent.mjs', 'package/signature.json']);
    const next = join(tmp, 'package', 'openpocket-agent.mjs');
    let doc = null;
    try { doc = JSON.parse(readFileSync(join(tmp, 'package', 'signature.json'), 'utf8')); } catch { /* no signature */ }
    const check = verifyAgentSignature(readFileSync(next), doc, keys);
    if (!check.ok) throw new Error(`update refused: ${check.reason}`);
    if (!newer(doc.version, VERSION)) throw new Error(`update refused: signed version ${doc.version} is not newer than ${VERSION}`);
    await execFileP(process.execPath, ['--check', next]);
    const keep = existsSync(file) ? file + '.prev' : null;
    if (keep) copyFileSync(file, keep);
    copyFileSync(next, file);
    return doc.version;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// ---- hand over after an update ----------------------------------------------------------------------------------------
// The old version never just exits. It writes update.json, starts a small watcher that does not depend on any agent file,
// and then leaves in the way that gets a new version running: a service exits non-zero (launchd KeepAlive with
// SuccessfulExit=false does not restart on 0), a hand-started agent spawns the new file itself.
// The new version removes update.json after its first heartbeat; if that has not happened in time the watcher puts the previous
// file back, stops the new process and starts the previous version.
export const UPDATE_MARK = join(HOME, 'update.json');
export const HANDOVER_EXIT_CODE = 75;
export const HEARTBEAT_WAIT_MS = 90_000;
export const ROLLBACK_SCRIPT = `
const fs = require('fs'), cp = require('child_process');
const [mark, file, prev, waitMs, mode, logFile] = process.argv.slice(1);
const log = (m) => { try { fs.appendFileSync(logFile, new Date().toISOString() + ' ' + m + '\\n'); } catch {} };
const start = Date.now();
const timer = setInterval(() => {
  if (!fs.existsSync(mark)) { log('Update check: the new version sent a heartbeat; update confirmed.'); process.exit(0); }
  if (Date.now() - start < Number(waitMs)) return;
  clearInterval(timer);
  let pid = 0; try { pid = JSON.parse(fs.readFileSync(mark, 'utf8')).pid || 0; } catch {}
  log('Update check: no heartbeat from the new version in ' + Math.round(Number(waitMs) / 1000) + ' s; rolling back to the previous version.');
  try { fs.copyFileSync(prev, file); fs.rmSync(mark, { force: true }); log('Update check: previous version restored.'); } catch (e) { log('Update check: rollback failed: ' + e.message); process.exit(1); }
  if (pid) { try { process.kill(pid); } catch {} }
  if (mode === 'hand') {
    const out = fs.openSync(logFile, 'a');
    cp.spawn(process.execPath, [file, 'run'], { detached: true, stdio: ['ignore', out, out] }).unref();
    log('Update check: previous version started.');
  } else log('Update check: the service restarts the previous version.');
  process.exit(0);
}, 1000);
`;
export const readUpdateMark = (file = UPDATE_MARK) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export const writeUpdateMark = (m, file = UPDATE_MARK) => { try { writeFileSync(file, JSON.stringify(m)); } catch { /* read-only home */ } };
export function confirmUpdate(file = UPDATE_MARK, version = VERSION) {
  const m = readUpdateMark(file);
  if (!m || m.to !== version) return false;
  rmSync(file, { force: true });
  log(`Update to ${version} confirmed: the heartbeat got through.`);
  return true;
}
/** Starts the watcher, then either exits for the service to restart us or starts the new version by hand. */
export function handOver(version, o = {}) {
  const { file = join(HOME, 'agent.mjs'), mark = UPDATE_MARK, service = process.env.OPENPOCKET_SERVICE || '', exit = (c) => process.exit(c), spawnFn = spawn, waitMs = HEARTBEAT_WAIT_MS, logFile = join(HOME, 'agent.log') } = o;
  const mode = service ? 'service' : 'hand';
  writeUpdateMark({ from: VERSION, to: version, at: new Date().toISOString(), mode, pid: null }, mark);
  spawnFn(process.execPath, ['-e', ROLLBACK_SCRIPT, mark, file, file + '.prev', String(waitMs), mode, logFile], { detached: true, stdio: 'ignore' }).unref();
  log('Update: watcher started; it rolls back if the new version sends no heartbeat.');
  if (mode === 'hand') {
    let out = 'ignore'; try { out = openSync(logFile, 'a'); } catch { /* no log file */ }
    spawnFn(process.execPath, [file, 'run'], { detached: true, stdio: ['ignore', out, out] }).unref();
    log('Update: started the new version by hand; this one stops.');
    exit(0);
  } else {
    log(`Update: exiting with code ${HANDOVER_EXIT_CODE} so the service starts the new version.`);
    exit(HANDOVER_EXIT_CODE);
  }
}

// --name value, and bare flags (--follow, -f, --daemon) as true; a plain first word is `_`.
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-f') out.follow = true;
    else if (a.startsWith('--')) { const next = argv[i + 1]; if (next === undefined || next.startsWith('-')) out[a.slice(2)] = true; else out[a.slice(2)] = argv[++i]; }
    else if (out._ === undefined) out._ = a;
  }
  return out;
}

// npx starts the agent through a symlink in .bin, so compare real paths.
const isMain = (() => { try { return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) {
  const [cmd = 'run', ...rest] = process.argv.slice(2);
  if (cmd === '--version' || cmd === 'version' || cmd === '-v') { console.log(VERSION); process.exit(0); }
  const logArgs = () => { const a = parseArgs(rest); if (a._ !== undefined && a.job === undefined) a.job = a._; return a; };
  const go = cmd === 'install-service' ? Promise.resolve().then(() => { if (parseArgs(rest).daemon !== undefined || rest.includes('--daemon')) installDaemon(); else { if (!installAutostart()) throw new Error('Could not set up autostart here.'); log('Autostart installed.'); } }) : cmd === 'pair' ? pair(parseArgs(rest)) : cmd === 'status' ? Promise.resolve(status()) : cmd === 'logs' ? logs(logArgs()) : cmd === 'run' ? run() : Promise.reject(new Error(`Unknown command ${cmd}. Use pair, run, status, logs or --version.`));
  go.catch((err) => { console.error(err.message); process.exit(1); });
}
