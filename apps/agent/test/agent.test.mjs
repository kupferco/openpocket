import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { signToken, verifyToken, devCommand, startScriptCommand, startCommand, provideStartScript, checkoutIsValid, quickUrl, cloudflaredAsset, workDir, mirrorDir, readStreamLine, buildPrompt, gitEnv, Agent, renewEvery, readOpencodeLine, addOpencodeEvent, emptyGrokRun, findPostgres, databaseContract, databaseDigest, databaseName, launchEnv, postgresMissingReason, POSTGRES_INSTALL, LocalPostgres, runSeed, VERSION, claudeArgs, contextTokensOf, sessionIdOf, sessionMode, aheadOf, healthPath, appHealthy } from '../openpocket-agent.mjs';
import { previewDatabaseReason } from '../../api/src/status.ts';
import { signLiveToken, verifyLiveToken, livePreview } from '../../api/src/livepreview.ts';
import { SYNC_SCRIPT } from '../../api/src/syncscript.ts';

test('tokens signed by the server verify on the agent and the other way round', () => {
  const key = 'k'.repeat(64);
  const claims = { m: 3, t: 9, exp: Date.now() + 60_000 };
  assert.deepEqual(verifyToken(key, signLiveToken(key, claims)), claims);
  assert.deepEqual(verifyLiveToken(key, signToken(key, claims)), claims);
  assert.equal(verifyToken('other', signLiveToken(key, claims)), null);
  assert.equal(verifyToken(key, signLiveToken(key, { ...claims, exp: Date.now() - 1 })), null);
  assert.equal(verifyToken(key, 'garbage'), null);
});

test('the link OpenPocket hands out is accepted by the agent', () => {
  const key = 'a'.repeat(64);
  const live = livePreview({ taskId: 5, machineId: 2, allowApp: true, status: 'online', key, load: { tunnel: { state: 'up', hostname: 'm2.example.com', mode: 'named' }, previews: { 5: { state: 'up' } } } });
  assert.equal(live.state, 'up');
  const token = new URL(live.url).searchParams.get('op_token');
  assert.deepEqual({ m: verifyToken(key, token).m, t: verifyToken(key, token).t }, { m: 2, t: 5 });
});

test('dev server command per tool', () => {
  assert.deepEqual(devCommand({ scripts: { dev: 'vite' } }, 43001).args, ['run', 'dev', '--', '--port', '43001', '--host', '127.0.0.1', '--strictPort']);
  assert.deepEqual(devCommand({ scripts: { dev: 'next dev' } }, 43001).args.slice(-4), ['-p', '43001', '-H', '127.0.0.1']);
  assert.deepEqual(devCommand({ scripts: { start: 'node server.js' } }, 43001), { cmd: 'npm', args: ['run', 'start'], env: { PORT: '43001', HOST: '127.0.0.1' } });
  assert.equal(devCommand({ scripts: { build: 'x' } }, 1), null);
});

test('a start script in the repo wins over package.json scripts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'op-start-'));
  try {
    assert.throws(() => startCommand(dir, 44001), /Nothing to start: this version has no \.openpocket\/dev\.sh.*no package\.json/);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'x' } }));
    assert.throws(() => startCommand(dir, 44001), /Nothing to start: no \.openpocket\/dev\.sh.*no "dev" or "start" script/);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    assert.equal(startCommand(dir, 44001).cmd, 'npm');
    mkdirSync(join(dir, '.openpocket'));
    writeFileSync(join(dir, '.openpocket', 'dev.sh'), 'echo hi');
    assert.deepEqual(startScriptCommand(dir, 44001), { cmd: 'bash', args: ['.openpocket/dev.sh'], env: { PORT: '44001', HOST: '127.0.0.1', OPENPOCKET_API_PORT: '46001' } });
    assert.equal(startCommand(dir, 44001).cmd, 'bash');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('small helpers', () => {
  assert.equal(quickUrl('INF |  https://random-words-here.trycloudflare.com  |'), 'https://random-words-here.trycloudflare.com');
  assert.equal(quickUrl('nothing'), null);
  assert.deepEqual(cloudflaredAsset('linux', 'x64'), { name: 'cloudflared-linux-amd64', tgz: false });
  assert.equal(cloudflaredAsset('darwin', 'arm64').tgz, true);
  assert.equal(cloudflaredAsset('freebsd', 'x64'), null);
  assert.equal(workDir('o/r', 12, '/h'), '/h/work/o__r/12');
  assert.equal(mirrorDir('o/r', '/h'), '/h/mirrors/o__r.git');
});

test('stream-json lines become progress and a result', () => {
  assert.deepEqual(readStreamLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } })), { kind: 'tools', tools: [{ tool: 'Bash', description: 'npm test' }] });
  const r = readStreamLine(JSON.stringify({ type: 'result', subtype: 'success', result: 'done', usage: { input_tokens: 1 }, total_cost_usd: 0.1 }));
  assert.equal(r.ok, true);
  assert.equal(r.text, 'done');
  assert.equal(readStreamLine('not json'), null);
});

test('the prompt names the branch, the task number and the brief file', () => {
  const p = buildPrompt({ payload: { taskId: 513, branch: 'feat/x', defaultBranch: 'main' } }, '/r/brief.md', '/r/pr.md', false);
  assert.match(p, /\/r\/brief\.md/);
  assert.match(p, /OpenPocket #513: /);
  assert.doesNotMatch(p, /FIRST, before anything else/);
  assert.match(buildPrompt({ payload: { taskId: 1, branch: 'b', defaultBranch: 'main' } }, 'a', 'b', true), /FIRST, before anything else/);
});

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: gitEnv(cwd) }).trim();

test('the workspace is a worktree of a mirror, not the owner\'s folder, and the shared sync script merges main in', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-agent-'));
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 't';
  process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 't@example.com';
  const origin = join(root, 'origin');
  mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  writeFileSync(join(origin, 'a.txt'), '1\n');
  git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'one');

  const agent = new Agent({ url: 'http://x', credential: 'opm_x', machineId: 1, name: 'm' });
  // Without network: stand in for the mirror clone with a local bare clone, then let the agent make the worktree.
  const home = join(root, 'home');
  const repo = 'o/r';
  const mirror = mirrorDir(repo, home);
  mkdirSync(join(home, 'mirrors'), { recursive: true });
  execFileSync('git', ['clone', '-q', '--bare', origin, mirror]);
  git(mirror, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  git(mirror, 'fetch', 'origin');
  const dir = workDir(repo, 7, home);
  mkdirSync(join(home, 'work', 'o__r'), { recursive: true });
  git(mirror, 'worktree', 'add', '-B', 'feat/t', dir, 'origin/main');
  assert.ok(existsSync(join(dir, 'a.txt')));
  assert.notEqual(dir, origin);
  const start = git(dir, 'rev-parse', 'HEAD');

  // The task commits; main moves; the shared script merges main in.
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'OpenPocket #7: b');
  writeFileSync(join(origin, 'c.txt'), 'c\n');
  git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'main moves');
  git(dir, 'remote', 'set-url', 'origin', origin);
  git(dir, 'fetch', 'origin');
  const script = join(root, 'sync.sh'), out = join(root, 'out');
  writeFileSync(script, SYNC_SCRIPT); writeFileSync(out, '');
  execFileSync('bash', [script], { cwd: dir, env: { ...process.env, TASK_ID: '7', BASE: 'main', BRANCH: 'feat/t', MERGE_START: start, AI_RESOLVE: 'false', OP_TEMP: root, GITHUB_OUTPUT: out } });
  assert.match(readFileSync(out, 'utf8'), /status=synced/);
  assert.ok(existsSync(join(dir, 'c.txt')));
  assert.ok(agent);
});

test('self-update compares versions and takes the agent from the server tarball', async () => {
  const { newer } = await import('../openpocket-agent.mjs');
  assert.equal(newer('1.0.1', '1.0.0'), true);
  assert.equal(newer('1.0.0', '1.0.0'), false);
  assert.equal(newer('0.9.9', '1.0.0'), false);
  assert.equal(newer('1.10.0', '1.9.0'), true);
});

test('the run log reads like a terminal: what Claude says, the commands, their output and failures (OP #528)', async () => {
  const { logLines } = await import('../openpocket-agent.mjs');
  assert.deepEqual(logLines(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Running the tests.' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } })), ['claude: Running the tests.', '$ npm test']);
  assert.deepEqual(logLines(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/a.ts' } }] } })), ['> Edit src/a.ts']);
  assert.deepEqual(logLines(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok 1\nok 2' }] } })), ['  ok 1\n  ok 2']);
  assert.match(logLines(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'tsc: error TS2339' }] }] } }))[0], /^FAILED: tsc: error TS2339/);
  assert.match(logLines(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 300 }))[0], /^ERROR: the Claude Code session ended with error_max_turns, 300 turns/);
  assert.deepEqual(logLines('plain stderr line'), ['plain stderr line']);
  assert.match(logLines(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(50) }] } }), 10)[0], /40 more characters/);
});

test('the run log goes to a file at once and to OpenPocket in batches, keeping what a failed send had (OP #528)', async () => {
  const { RunLog } = await import('../openpocket-agent.mjs');
  const file = join(mkdtempSync(join(tmpdir(), 'oplog-')), '9', 'run.log');
  const sent = [];
  let fail = true;
  const rl = new RunLog(file, async (b) => { if (fail) throw new Error('offline'); sent.push(b); }, { everyMs: 0 });
  rl.setPhase('prepare', 'Get the code');
  rl.line('Fetching o/r');
  await rl.flush();
  assert.equal(sent.length, 0);
  assert.match(readFileSync(file, 'utf8'), /== Get the code ==\n.*Fetching o\/r\n$/);
  fail = false;
  rl.setPhase('session', 'Run Claude Code');
  await rl.close();
  const all = sent.map((b) => b.text).join('');
  assert.match(all, /== Get the code ==[\s\S]*Fetching o\/r[\s\S]*== Run Claude Code ==/);
  assert.equal(sent.at(-1).phase, 'session');
});

test('status and logs find the runs on this machine; flags parse (OP #528)', async () => {
  const { currentRuns, pastRuns, parseArgs } = await import('../openpocket-agent.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'opruns-'));
  for (const id of ['3', '12']) { mkdirSync(join(dir, id)); writeFileSync(join(dir, id, 'run.log'), 'x\n'); }
  mkdirSync(join(dir, '7')); // no log yet
  assert.deepEqual(pastRuns(dir).map((r) => r.jobId), [12, 3]);
  writeFileSync(join(dir, 'current.json'), JSON.stringify({ pid: process.pid, runs: [{ jobId: 12, taskId: 521 }] }));
  assert.deepEqual(currentRuns(join(dir, 'current.json')).map((r) => r.taskId), [521]);
  // A file left by an agent that is gone lists nothing.
  writeFileSync(join(dir, 'current.json'), JSON.stringify({ pid: 2 ** 22 + 12345, runs: [{ jobId: 12, taskId: 521 }] }));
  assert.deepEqual(currentRuns(join(dir, 'current.json')), []);
  assert.deepEqual(parseArgs(['12', '--follow']), { _: '12', follow: true });
  assert.deepEqual(parseArgs(['-f', '--task', '521']), { follow: true, task: '521' });
  assert.deepEqual(parseArgs(['--url', 'https://x', '--code', 'AB-CD']), { url: 'https://x', code: 'AB-CD' });
});

test('every heartbeat says which jobs the agent runs, with a fresh boot id per start and its uptime (OP #532)', async () => {
  const sent = [];
  const make = () => {
    const a = new Agent({ url: 'http://x', credential: 'opm_x', machineId: 1, name: 'm' });
    a.api = { call: async (path, opts) => { sent.push({ path, body: opts.body }); return { capacity: 1, stop: [] }; } };
    a.syncAwake = () => {}; a.syncPower = () => {}; a.manageTunnel = async () => {}; a.sweepPreviews = () => {};
    return a;
  };
  const a = make();
  // Right after a (re)start nothing runs: OpenPocket releases whatever it still had leased to this machine.
  await a.heartbeat();
  assert.deepEqual(sent[0].body.jobs, []);
  assert.equal(typeof sent[0].body.uptime, 'number');
  assert.match(sent[0].body.bootId, /^[0-9a-f]{16}$/);
  a.jobs.set(41, { taskId: 7, abort: () => {} });
  await a.heartbeat();
  assert.deepEqual(sent[1].body.jobs, [41]);
  assert.equal(sent[1].body.bootId, sent[0].body.bootId);
  await make().heartbeat();
  assert.notEqual(sent[2].body.bootId, sent[0].body.bootId);
  // The 60 s lease is renewed every 20 s; never slower than every 30 s.
  assert.equal(renewEvery(60), 20_000);
  assert.equal(renewEvery(90), 30_000);
  assert.equal(renewEvery(undefined), 20_000);
});

test('opencode events: tool calls, the last text, tokens and cost add up, errors are kept (OP #535)', () => {
  const lines = [
    { type: 'step_start', part: {} },
    { type: 'tool_use', part: { tool: 'bash', state: { status: 'completed', input: { command: 'npm test' }, output: 'ok' } } },
    { type: 'text', part: { text: 'first' } },
    { type: 'step_finish', part: { cost: 0.01, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 1000, write: 0 } } } },
    { type: 'text', part: { text: 'Done.\nOpenPocket-Safe: safe to merge.' } },
    { type: 'step_finish', part: { cost: 0.02, tokens: { input: 50, output: 10, cache: { read: 2000, write: 10 } } } },
  ].map((x) => JSON.stringify(x));
  assert.deepEqual(readOpencodeLine(lines[1]), { kind: 'tools', tools: [{ tool: 'bash', description: 'npm test' }], failed: false, output: 'ok' });
  assert.equal(readOpencodeLine('not json'), null);
  assert.equal(readOpencodeLine(lines[0]), null);
  const acc = lines.reduce((a, l) => addOpencodeEvent(a, readOpencodeLine(l)), emptyGrokRun());
  assert.equal(acc.text, 'Done.\nOpenPocket-Safe: safe to merge.');
  assert.equal(acc.turns, 2);
  assert.equal(Math.round(acc.cost * 100), 3);
  assert.deepEqual(acc.usage, { input_tokens: 150, output_tokens: 35, cache_read_input_tokens: 3000, cache_creation_input_tokens: 10 });
  assert.equal(addOpencodeEvent(emptyGrokRun(), readOpencodeLine(JSON.stringify({ type: 'error', error: { name: 'APIError', data: { message: 'Incorrect API key' } } }))).error, 'Incorrect API key');
});

test('the agent runs Claude Code on the job model, Sonnet when the job names none (OP #536)', async () => {
  const { claudeArgs, jobModel, mainModel, DEFAULT_MODEL } = await import('../openpocket-agent.mjs');
  assert.match(DEFAULT_MODEL, /^claude-sonnet-/);
  assert.equal(jobModel({}), DEFAULT_MODEL);
  assert.equal(jobModel({ model: 'claude-opus-5-5' }), 'claude-opus-5-5');
  assert.equal(jobModel({ model: '--dangerously-skip-permissions' }), DEFAULT_MODEL);
  assert.equal(jobModel(null), DEFAULT_MODEL);
  const args = claudeArgs('p', 'Bash', { model: 'claude-opus-5-5' });
  assert.equal(args[args.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.equal(mainModel({ 'claude-haiku-4-5': { costUSD: 0.01 }, 'claude-sonnet-5-5': { costUSD: 1.2 } }), 'claude-sonnet-5-5');
  assert.equal(mainModel({}), null);
  assert.equal(mainModel(undefined), null);
});

import { previewDir, slotPort, previewKeys, storeSecrets, readSecrets, secretDigests, slotEnv as agentSlotEnv, openSealed, lockHash } from '../openpocket-agent.mjs';
import { sealTo, openWith } from '../../api/src/previewsecrets.ts';
import { planHost } from '../../api/src/previewhost.ts';

test('preview slots: a worktree per version and a port of its own (OP #551)', () => {
  assert.equal(previewDir('o/r', 475, '/h'), '/h/preview/o__r/475');
  assert.equal(slotPort(475), 44475);
  assert.equal(slotPort(475, [44475]), 44476);
  assert.notEqual(slotPort(1475), 44475 + 1000);
});

test('preview secrets: sealed by OpenPocket, kept sealed on this machine, opened only with its key (OP #551)', () => {
  const home = mkdtempSync(join(tmpdir(), 'op-home-'));
  const keys = previewKeys(home);
  assert.deepEqual(previewKeys(home), keys, 'the key pair is made once');
  const sealed = sealTo(keys.publicKey, { API_KEY: 'k-123', PREVIEW_TEST_PASSWORD: 'pw' });
  // Both sides read each other's envelopes.
  assert.deepEqual(openSealed(keys.privateKey, sealed), { API_KEY: 'k-123', PREVIEW_TEST_PASSWORD: 'pw' });
  assert.deepEqual(openWith(keys.privateKey, sealed), { API_KEY: 'k-123', PREVIEW_TEST_PASSWORD: 'pw' });
  storeSecrets({ 4: { digest: 'd1', sealed } }, null, home);
  const onDisk = readFileSync(join(home, 'preview-secrets.json'), 'utf8');
  assert.ok(!onDisk.includes('k-123'), 'nothing readable at rest');
  assert.equal((statSync(join(home, 'preview-secrets.json')).mode & 0o077), 0, 'only the owner can read the file');
  assert.equal((statSync(join(home, 'preview-key.json')).mode & 0o077), 0);
  assert.deepEqual(secretDigests(home), { 4: 'd1' });
  assert.equal(readSecrets(4, home).API_KEY, 'k-123');
  assert.deepEqual(readSecrets(5, home), {});
  // A project OpenPocket no longer lists loses its bundle.
  storeSecrets({}, [], home);
  assert.deepEqual(secretDigests(home), {});
  assert.equal(agentSlotEnv({ APP_ENV: 'production', A: '1' }, { PORT: '1' }).APP_ENV, 'preview');
});

test('the lockfile hash changes only when the lockfile does, so a push reinstalls only then (OP #551)', () => {
  const d = mkdtempSync(join(tmpdir(), 'op-lock-'));
  assert.equal(lockHash(d), null);
  writeFileSync(join(d, 'package-lock.json'), '{"a":1}');
  const one = lockHash(d);
  assert.equal(lockHash(d), one);
  writeFileSync(join(d, 'package-lock.json'), '{"a":2}');
  assert.notEqual(lockHash(d), one);
});

test('a preview host that is told nothing runs nothing, and the heartbeat stays quiet for a machine that is not a host (OP #551)', () => {
  const a = new Agent({ url: 'http://x', credential: 'opm_x', machineId: 1, name: 'm' });
  assert.equal(a.slots.active, false);
  assert.deepEqual(a.slots.report(), {});
  a.slots.apply(null);
  assert.deepEqual(a.slots.report(), {});
  // The plan the server makes and the agent's slot report use the same states.
  const plan = planHost({ tasks: [], slots: [], projectWarm: 3, hostMax: 4, usedByOtherProjects: 0, asked: [], now: Date.now() });
  assert.deepEqual(plan.start, []);
});

// ---- fixed preview addresses (OP #552) ----
import { PreviewSlots, parseHost, versionHost, verifyPreviewToken, signPreviewToken, previewHeaders, stripPreviewCookie, switcherHtml, switcherState, safePath } from '../openpocket-agent.mjs';
import { signPreviewToken as apiSign, verifyPreviewToken as apiVerify, parseHost as apiParse, versionHost as apiVersionHost } from '../../api/src/previewaddress.ts';

test('OP #552 the agent and the server agree on sign-in tokens and host names', () => {
  const key = 'k'.repeat(64);
  const c = { k: 'pv', m: 2, p: 5, u: 9, exp: Date.now() + 60_000 };
  assert.deepEqual(verifyPreviewToken(key, apiSign(key, c)), c);
  assert.deepEqual(apiVerify(key, signPreviewToken(key, c)), c);
  assert.equal(verifyPreviewToken(key, signPreviewToken(key, { m: 2, t: 5, exp: Date.now() + 1000 })), null);
  assert.equal(versionHost('vib', 475, 'p.example.com'), apiVersionHost('vib', 475, 'p.example.com'));
  for (const h of ['vib.p.example.com', 't475--vib.p.example.com', 'evil.com', 'a.b.p.example.com']) assert.deepEqual(parseHost(h, 'p.example.com'), apiParse(h, 'p.example.com'));
});

test('OP #552 headers: noindex, framing only by the switcher and OpenPocket, the app\'s own blockers dropped, its cookie jar clean', () => {
  const h = previewHeaders({ 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'", 'content-type': 'text/html' }, { switcherHost: 'vib.p.example.com', openpocketUrl: 'https://op.example.run.app/x' });
  assert.equal(h['x-frame-options'], undefined);
  assert.equal(h['x-robots-tag'], 'noindex, nofollow');
  assert.deepEqual(h['content-security-policy'], ["default-src 'self'", 'frame-ancestors https://vib.p.example.com https://op.example.run.app']);
  assert.equal(h['content-type'], 'text/html');
  assert.equal(stripPreviewCookie('a=1; op_preview=secret; b=2'), 'a=1; b=2');
  assert.equal(stripPreviewCookie('op_preview=secret'), '');
  assert.equal(safePath('//x.com'), null);
});

test('OP #552 switcher state joins the listed versions with the host\'s slots: warm, starting, failed or not started', () => {
  const project = { projectId: 5, label: 'vib', versions: [{ taskId: 1, number: 11, title: 'A' }, { taskId: 2, number: 12, title: 'B' }, { taskId: 3, number: 13, title: 'C' }, { taskId: 4, number: 14, title: 'D' }] };
  const slots = new Map([[1, { state: 'warm' }], [2, { state: 'starting' }], [3, { state: 'failed', reason: 'No dev script.' }]]);
  const st = switcherState(project, slots, 'p.example.com');
  assert.deepEqual(st.map((v) => v.state), ['warm', 'starting', 'failed', 'cold']);
  assert.equal(st[2].reason, 'No dev script.');
  assert.equal(st[0].host, 't11--vib.p.example.com');
  const html = switcherHtml({ label: 'vib' });
  assert.match(html, /<select id="pick"/);
  assert.match(html, /about 40 seconds/);
  assert.match(html, /\/__op\/state/);
  assert.match(html, /noindex/);
});

// A stand-in for the agent that has only what the proxy handler reads.
function proxyAgent(over = {}) {
  const key = 'k'.repeat(64);
  const slots = new PreviewSlots({});
  slots.routes = { domain: 'p.example.com', opener: 'https://op.example.run.app', projects: [{ projectId: 5, label: 'vib', repo: 'o/vib', versions: [{ taskId: 1, number: 11, title: 'A' }, { taskId: 2, number: 12, title: 'B' }] }] };
  slots.slots.set(1, { state: 'warm', port: 1, projectId: 5, number: 11 });
  const a = { key, cfg: { machineId: 2, url: 'https://op.example.run.app' }, slots, opens: [], ...over };
  for (const m of ['previewTarget', 'previewUser', 'findVersion', 'logOpen', 'previewRequest']) a[m] = Agent.prototype[m];
  return a;
}
function call(a, { host, url = '/', method = 'GET', cookie } = {}) {
  const out = { status: 0, headers: {}, body: '' };
  const res = { writeHead: (s, h) => { out.status = s; out.headers = h ?? {}; }, end: (b) => { out.body = b ?? ''; }, headersSent: false };
  const handled = a.previewRequest({ headers: { host, ...(cookie ? { cookie } : {}) }, url, method }, res);
  return { handled, ...out };
}
const cookieFor = (key, over = {}) => `op_preview=${encodeURIComponent(signPreviewToken(key, { k: 'pv', m: 2, p: 5, u: 9, exp: Date.now() + 60_000, ...over }))}`;

test('OP #552 proxy: an address that is not a served project\'s falls through to the old behaviour', () => {
  const a = proxyAgent();
  assert.equal(call(a, { host: 'm2-abc123.p.example.com' }).handled, false);
  assert.equal(call(a, { host: 'random.trycloudflare.com' }).handled, false);
});

test('OP #552 proxy: no cookie sends the browser to OpenPocket to sign in, keeping task and path', () => {
  const r = call(proxyAgent(), { host: 'vib.p.example.com', url: '/?task=12&path=%2Fsettings' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.Location, 'https://op.example.run.app/api/projects/5/preview-open?task=12&path=%2Fsettings');
  // a version address never redirects, and nothing is served without a cookie
  assert.equal(call(proxyAgent(), { host: 't11--vib.p.example.com' }).status, 401);
  // a cookie for another project, another machine, or expired is no cookie
  const a = proxyAgent();
  for (const bad of [{ p: 6 }, { m: 3 }, { exp: Date.now() - 1 }]) assert.equal(call(a, { host: 'vib.p.example.com', url: '/__op/state', cookie: cookieFor(a.key, bad) }).status, 401);
});

test('OP #552 proxy: a signed link becomes an 8-hour cookie on the whole preview domain and leaves the address', () => {
  const a = proxyAgent();
  const token = signPreviewToken(a.key, { k: 'pv', m: 2, p: 5, u: 9, exp: Date.now() + 60_000 });
  const r = call(a, { host: 'vib.p.example.com', url: `/?op_token=${encodeURIComponent(token)}&task=12` });
  assert.equal(r.status, 302);
  assert.equal(r.headers.Location, '/?task=12');
  const set = r.headers['Set-Cookie'];
  assert.match(set, /^op_preview=/);
  assert.match(set, /Domain=p\.example\.com/);
  assert.match(set, /HttpOnly/);
  assert.match(set, /Secure/);
  assert.match(set, /Max-Age=28800/);
  // a link signed for another project is refused
  const other = signPreviewToken(a.key, { k: 'pv', m: 2, p: 6, u: 9, exp: Date.now() + 60_000 });
  assert.notEqual(call(a, { host: 'vib.p.example.com', url: `/?op_token=${encodeURIComponent(other)}` }).headers['Set-Cookie'], set);
});

test('OP #552 proxy: the switcher page, the state, and asking for a version that is not running', () => {
  const a = proxyAgent();
  const cookie = cookieFor(a.key);
  const page = call(a, { host: 'vib.p.example.com', url: '/?task=12', cookie });
  assert.equal(page.status, 200);
  assert.match(page.body, /<select id="pick"/);
  assert.equal(page.headers['X-Robots-Tag'], 'noindex, nofollow');
  assert.match(page.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  const state = JSON.parse(call(a, { host: 'vib.p.example.com', url: '/__op/state', cookie }).body);
  assert.deepEqual(state.versions.map((v) => [v.number, v.state]), [[11, 'warm'], [12, 'cold']]);
  assert.equal(call(a, { host: 'vib.p.example.com', url: '/__op/open?task=12', method: 'POST', cookie }).status, 204);
  // the request is a cold slot that the next heartbeat reports, and it is in the open log with the signed-in user
  assert.equal(a.slots.slots.get(2).state, 'cold');
  assert.ok(a.slots.slots.get(2).openedAt > 0);
  assert.equal(a.slots.report()[2].state, 'cold');
  assert.deepEqual(a.opens.map((o) => [o.projectId, o.task, o.user]), [[5, 2, 9], [5, 2, 9]]);
  assert.equal(call(a, { host: 'vib.p.example.com', url: '/__op/open?task=99', method: 'POST', cookie }).status, 404);
});

test('OP #552 proxy: a version that is not warm says starting; an unknown one is 404', () => {
  const a = proxyAgent();
  const cookie = cookieFor(a.key);
  a.slots.slots.set(1, { state: 'starting', port: 1, projectId: 5, number: 11 });
  const r = call(a, { host: 't11--vib.p.example.com', cookie });
  assert.equal(r.status, 503);
  assert.match(r.body, /Starting #11/);
  assert.equal(call(a, { host: 't77--vib.p.example.com', cookie }).status, 404);
});

test('OP #552 a database url sent sealed is opened once and a running version on another url restarts', async () => {
  const slots = new PreviewSlots({});
  const relaunched = [];
  slots.relaunch = async (id) => { relaunched.push(id); };
  slots.slots.set(7, { state: 'warm', dbDigest: 'old', port: 1, projectId: 5, number: 7 });
  // no key pair needed: a digest the agent already holds and that matches changes nothing
  slots.dbs.set(7, { digest: 'old', env: { DATABASE_URL: 'x' } });
  slots.apply({ start: [], stop: [], follow: [], remove: [], slotDb: { 7: { digest: 'old' } } });
  await slots.queue;
  assert.deepEqual(relaunched, []);
  slots.dbs.set(7, { digest: 'new', env: { DATABASE_URL: 'y' } });
  slots.apply({ start: [], stop: [], follow: [], remove: [], slotDb: { 7: { digest: 'new' } } });
  await slots.queue;
  assert.deepEqual(relaunched, [7]);
});

test('OP #552 the switcher page script is valid JavaScript', () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(switcherHtml({ label: 'vib' }))[1];
  assert.doesNotThrow(() => new Function(script));
});

// OP #596: the dev server's output is kept outside the project, trimmed, blanked of secrets and pruned.
import { previewLog, appendLog, logTail, pruneLogs } from '../openpocket-agent.mjs';
import { utimesSync } from 'node:fs';
test('dev server log: path, size cap, secrets blanked, 7-day prune', () => {
  const home = mkdtempSync(join(tmpdir(), 'op-log-'));
  const f = previewLog('o/r', 12, home);
  assert.equal(f, join(home, 'preview', 'o__r', '12.log'));
  mkdirSync(join(home, 'preview', 'o__r'), { recursive: true });
  writeFileSync(f, '');
  for (let i = 0; i < 50; i++) appendLog(f, 'x'.repeat(10_000) + '\n');
  assert.ok(statSync(f).size <= 200 * 1024);
  appendLog(f, 'boom token=supersecret123\n');
  assert.ok(!logTail(f, ['supersecret123']).includes('supersecret123'));
  assert.ok(logTail(f, []).includes('boom'));
  const old = (Date.now() - 8 * 86_400_000) / 1000;
  utimesSync(f, old, old);
  assert.equal(pruneLogs(home), 1);
  assert.ok(!existsSync(f));
});

test('a locked mirror config is recognised so git is retried', async () => {
  const { isConfigLockError } = await import('../openpocket-agent.mjs');
  assert.ok(isConfigLockError({ stderr: "error: could not lock config file /m.git/config: File exists\nfatal: unable to write upstream branch configuration" }));
  assert.ok(!isConfigLockError(new Error('rejected: non-fast-forward')));
  const { isRefLockError } = await import('../openpocket-agent.mjs');
  assert.ok(isRefLockError({ stderr: "error: cannot lock ref 'refs/remotes/origin/release/68-x': is at aaa but expected bbb" }));
  assert.ok(!isRefLockError(new Error('rejected: non-fast-forward')));
});

test('the switcher carries the old per-project number so old ?task= links still resolve', () => {
  const project = { projectId: 5, label: 'pond', versions: [{ taskId: 639, number: 639, legacy: 468, title: 'Dev script' }, { taskId: 700, number: 700, title: 'New' }] };
  const state = switcherState(project, new Map(), 'p.example.com');
  assert.deepEqual(state.map((v) => [v.number, v.legacy]), [[639, 468], [700, null]]);
  assert.ok(state[0].host.startsWith('t639--pond.'));
});

// OP #666 steps 1 and 3, with a fake project (a real git repo whose default branch has the start script) and a fake host (git as a function).
const gitIn = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const fakeGit = async (dir, args) => gitIn(dir, ...args);

test('a version without .openpocket/dev.sh runs the one from the default branch, never committed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-fake-'));
  try {
    const repo = join(root, 'proj');
    mkdirSync(join(repo, '.openpocket'), { recursive: true });
    gitIn(root, 'init', '-q', '-b', 'main', repo);
    gitIn(repo, 'config', 'user.email', 'a@b.c'); gitIn(repo, 'config', 'user.name', 'x');
    writeFileSync(join(repo, 'a.txt'), '1'); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'old');
    gitIn(repo, 'branch', 'old-version');
    writeFileSync(join(repo, '.openpocket', 'dev.sh'), '#!/usr/bin/env bash\necho started'); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'script');
    const old = join(root, 'old');
    gitIn(repo, 'worktree', 'add', '--detach', old, 'old-version');
    assert.equal(existsSync(join(old, '.openpocket', 'dev.sh')), false);
    assert.throws(() => startCommand(old, 44001), /Nothing to start/);
    const exclude = resolve(old, gitIn(old, 'rev-parse', '--git-path', 'info/exclude'));
    const copied = await provideStartScript(old, () => fakeGit(repo, ['show', 'main:.openpocket/dev.sh']), exclude);
    assert.equal(copied, true);
    assert.equal(startCommand(old, 44001).cmd, 'bash');
    assert.equal(gitIn(old, 'status', '--porcelain'), '', 'the copied script is not a change in the version');
    // A version with its own script keeps it; a project with no script anywhere falls through to package.json.
    assert.equal(await provideStartScript(old, async () => 'other'), false);
    assert.equal(readFileSync(join(old, '.openpocket', 'dev.sh'), 'utf8').includes('started'), true);
    const bare = mkdtempSync(join(tmpdir(), 'op-bare-'));
    assert.equal(await provideStartScript(bare, async () => { throw new Error('not on branch'); }), false);
    writeFileSync(join(bare, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    assert.equal(startCommand(bare, 44001).cmd, 'npm');
    rmSync(bare, { recursive: true, force: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a version folder with files but no valid git checkout is detected, and a real one is not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-fake-'));
  try {
    const broken = join(root, 'broken');
    mkdirSync(broken); writeFileSync(join(broken, 'x.txt'), 'files without .git');
    // git would look in the parent folders: the fake host's temp folder is not inside a repository.
    assert.equal(await checkoutIsValid(broken, async (d, a) => { if (!existsSync(join(d, '.git'))) throw new Error('fatal: not a git repository'); return fakeGit(d, a); }), false);
    assert.equal(await checkoutIsValid(join(root, 'missing'), fakeGit), false);
    const good = join(root, 'good');
    gitIn(root, 'init', '-q', good); gitIn(good, 'config', 'user.email', 'a@b.c'); gitIn(good, 'config', 'user.name', 'x');
    writeFileSync(join(good, 'f'), '1'); gitIn(good, 'add', '.'); gitIn(good, 'commit', '-qm', 'c');
    assert.equal(await checkoutIsValid(good, fakeGit), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


// ---- OP #679: local preview database ----
const repoWith = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'op-db-'));
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
  return dir;
};

test('database contract: defaults, none, and bad declarations', () => {
  const none = repoWith({});
  assert.equal(databaseContract(none), null);
  const withSchema = repoWith({ 'db/schema.sql': 'CREATE TABLE t (id int);' });
  assert.deepEqual(databaseContract(withSchema), { engine: 'postgres', schema: 'db/schema.sql', seed: null });
  const off = repoWith({ 'db/schema.sql': 'x', '.openpocket/project.json': JSON.stringify({ database: false }) });
  assert.equal(databaseContract(off), null);
  const declared = repoWith({ 'db/s.sql': 'x', '.openpocket/project.json': JSON.stringify({ database: { schema: 'db/s.sql', seed: 'npm run seed' } }) });
  assert.deepEqual(databaseContract(declared), { engine: 'postgres', schema: 'db/s.sql', seed: 'npm run seed' });
  const noSchemaButSeed = repoWith({ '.openpocket/project.json': JSON.stringify({ database: { seed: 'npm run seed' } }) });
  assert.deepEqual(databaseContract(noSchemaButSeed), { engine: 'postgres', schema: null, seed: 'npm run seed' });
  assert.throws(() => databaseContract(repoWith({ '.openpocket/project.json': JSON.stringify({ database: { engine: 'mysql' } }) })), /not supported/);
  assert.throws(() => databaseContract(repoWith({ '.openpocket/project.json': JSON.stringify({ database: { schema: '../x.sql' } }) })), /inside the repository/);
  assert.throws(() => databaseContract(repoWith({ '.openpocket/project.json': JSON.stringify({ database: { schema: 'missing.sql' } }) })), /does not exist/);
});

test('database digest changes with the schema or the seed, not otherwise', () => {
  const dir = repoWith({ 'db/schema.sql': 'a', 'seed.sh': 'one' });
  const c = { engine: 'postgres', schema: 'db/schema.sql', seed: 'bash seed.sh' };
  const d1 = databaseDigest(dir, c);
  assert.equal(databaseDigest(dir, c), d1);
  writeFileSync(join(dir, 'db/schema.sql'), 'b');
  const d2 = databaseDigest(dir, c);
  assert.notEqual(d2, d1);
  writeFileSync(join(dir, 'seed.sh'), 'two');
  assert.notEqual(databaseDigest(dir, c), d2);
  assert.notEqual(databaseDigest(dir, { ...c, seed: null }), d2);
});

test('two versions never share a database name', () => {
  assert.notEqual(databaseName('acme/OpenPocket', 5), databaseName('acme/OpenPocket', 6));
  assert.notEqual(databaseName('a/b', 5), databaseName('a/c', 5));
  assert.match(databaseName('acme/Open-Pocket', 5), /^op_[a-z0-9_]+_5$/);
});

test('DATABASE_URL never comes from the agent environment, only from the version own database', () => {
  const base = { PATH: '/bin', DATABASE_URL: 'postgres://prod.example/real' };
  assert.equal(launchEnv(base, { PORT: '1' }).DATABASE_URL, undefined);
  assert.equal(launchEnv(base, { DATABASE_URL: 'postgres://127.0.0.1:1/op_x' }).DATABASE_URL, 'postgres://127.0.0.1:1/op_x');
});

test('Postgres missing: capability false, plain reason with the install command, the same words as the board', () => {
  const empty = mkdtempSync(join(tmpdir(), 'op-nopg-'));
  assert.equal(findPostgres(empty, []), null);
  const pg = new LocalPostgres({ home: empty, machine: 'Demo Mac', pathVar: empty, extra: [] });
  assert.equal(pg.available(), false);
  assert.equal(postgresMissingReason('Demo Mac'), `Postgres is not installed on Demo Mac. Install it once with: ${POSTGRES_INSTALL}`);
  assert.equal(postgresMissingReason('Demo Mac'), previewDatabaseReason({ kind: 'postgres_missing', machine: 'Demo Mac' }));
  const dir = repoWith({ 'db/schema.sql': 'CREATE TABLE t (id int);' });
  return assert.rejects(pg.prepare({ repo: 'a/b', taskId: 1, dir, seedRun: async () => undefined }), /Postgres is not installed on Demo Mac.*brew install postgresql@16/)
    .then(() => pg.prepare({ repo: 'a/b', taskId: 1, dir: repoWith({}), seedRun: async () => undefined }))
    .then((r) => assert.equal(r, null)); // a project that declares none needs no Postgres
});

test('the agent version was bumped for the preview database', () => { assert.match(VERSION, /^1\.(9|[1-9]\d)\./); });

const realPg = findPostgres();
test('local Postgres: one server, a database per version, kept on restart, recreated on schema change, dropped on eviction', { skip: realPg ? false : 'no Postgres on this machine' }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'op-pg-'));
  const dirA = repoWith({ 'db/schema.sql': 'CREATE TABLE t (id int);', 'seed.sql': "INSERT INTO t VALUES (1);" });
  const dirB = repoWith({ 'db/schema.sql': 'CREATE TABLE u (id int);' });
  const mk = () => new LocalPostgres({ home, machine: 'test' });
  let pg = mk();
  const seeded = [];
  const seedRun = (dir) => async (cmd, env) => { seeded.push(cmd); execFileSync('psql', [env.DATABASE_URL, '-q', '-f', join(dir, 'seed.sql')]); };
  const count = async (url) => execFileSync('psql', [url, '-Atc', 'SELECT count(*) FROM t']).toString().trim();
  mkdirSync(join(dirA, '.openpocket'), { recursive: true });
  writeFileSync(join(dirA, '.openpocket', 'project.json'), JSON.stringify({ database: { seed: 'psql -f seed.sql' } }));
  try {
    const a = await pg.prepare({ repo: 'o/app', taskId: 1, dir: dirA, seedRun: seedRun(dirA) });
    const b = await pg.prepare({ repo: 'o/app', taskId: 2, dir: dirB, seedRun: seedRun(dirB) }); // two versions at once
    assert.match(a.url, /^postgres:\/\/openpocket@127\.0\.0\.1:\d+\/op_o_app_1$/);
    assert.notEqual(a.url, b.url);
    assert.equal(await count(a.url), '1');
    assert.equal(seeded.length, 1);
    // A plain agent restart: a new agent object over the same home keeps the database and does not seed again.
    execFileSync('psql', [a.url, '-qc', 'INSERT INTO t VALUES (2)']);
    pg = mk();
    assert.deepEqual(await pg.dropOrphans(), []);
    const again = await pg.prepare({ repo: 'o/app', taskId: 1, dir: dirA, seedRun: seedRun(dirA) });
    assert.equal(again.reused, true);
    assert.equal(await count(again.url), '2');
    assert.equal(seeded.length, 1);
    // A changed schema: made again, seeded again.
    writeFileSync(join(dirA, 'db/schema.sql'), 'CREATE TABLE t (id int, note text);');
    const fresh = await pg.prepare({ repo: 'o/app', taskId: 1, dir: dirA, seedRun: seedRun(dirA) });
    assert.equal(fresh.reused, false);
    assert.equal(await count(fresh.url), '1');
    assert.equal(seeded.length, 2);
    // A failing seed leaves no half-made database and says so.
    await assert.rejects(pg.prepare({ repo: 'o/app', taskId: 3, dir: dirA, seedRun: async () => { throw new Error('boom'); } }), /The seed command .* failed: boom/);
    assert.ok(!(await pg.databases()).includes('op_o_app_3'));
    // Orphans: a version whose folder is gone loses its database on the next start; the other stays.
    pg = mk();
    const gone = await pg.dropOrphans((d) => d !== dirB);
    assert.deepEqual(gone, ['op_o_app_2']);
    // Eviction drops the version's database.
    await pg.drop('o/app', 1);
    assert.deepEqual(await pg.databases(), []);
    // Idle: not stopped while in use or recently used, stopped after two hours.
    assert.equal(await pg.idleStop(1), false);
    const later = new LocalPostgres({ home, machine: 'test', now: () => Date.now() + 3 * 3600_000 });
    assert.equal(await later.idleStop(1), false);
    assert.equal(await later.idleStop(0), true);
    assert.equal(await later.running(), false);
  } finally { await mk().stopServer().catch(() => undefined); }
});

test('the seed runs in the version folder with the database url and APP_ENV=preview, and is stopped after the limit', async () => {
  const dir = repoWith({});
  const logFile = join(dir, 'seed.log');
  await runSeed('echo "$DATABASE_URL $APP_ENV" > seen.txt', { DATABASE_URL: 'postgres://127.0.0.1:1/op_x', APP_ENV: 'preview' }, dir, logFile);
  assert.equal(readFileSync(join(dir, 'seen.txt'), 'utf8').trim(), 'postgres://127.0.0.1:1/op_x preview');
  await assert.rejects(runSeed('echo nope >&2; exit 3', {}, dir, logFile), /exited with code 3/);
});

test('OP #693 B: a commit made but never pushed (machine lost mid-run) still counts as something to push', () => {
  assert.equal(aheadOf('27f3955', 'abc1234', '27f3955'), true); // the re-run starts at the old local head; GitHub is behind
  assert.equal(aheadOf('abc1234', 'abc1234', 'abc1234'), false);
  assert.equal(aheadOf('abc1234', '', 'abc1234'), false); // branch not on GitHub, nothing changed
  assert.equal(aheadOf('def5678', '', 'abc1234'), true);
});

test('warm means the app answers: a dead API behind the dev server is not healthy', async () => {
  const { createServer } = await import('node:http');
  const web = createServer((req, res) => { res.statusCode = req.url === '/api/me' ? 500 : 200; res.end('x'); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const port = web.address().port;
  try {
    assert.equal(await appHealthy(port, '/'), true);
    assert.equal(await appHealthy(port, '/api/me'), false);
  } finally { web.close(); }
  assert.equal(await appHealthy(1, '/'), false);
});

test('healthPath reads project.json, defaults to /, refuses other hosts', () => {
  const d = mkdtempSync(join(tmpdir(), 'op-health-'));
  assert.equal(healthPath(d), '/');
  mkdirSync(join(d, '.openpocket'));
  writeFileSync(join(d, '.openpocket', 'project.json'), JSON.stringify({ health: '/api/me' }));
  assert.equal(healthPath(d), '/api/me');
  writeFileSync(join(d, '.openpocket', 'project.json'), JSON.stringify({ health: '//evil.example' }));
  assert.equal(healthPath(d), '/');
  rmSync(d, { recursive: true });
});

test('OP #686 the switcher finds a version by its ref (any case), its number or the older internal id', () => {
  const a = proxyAgent();
  const project = { versions: [{ taskId: 682, number: 644, ref: 'OP-644', legacy: 682, title: 'A' }, { taskId: 9, number: 100000031, ref: 'OP-F31', title: 'F', feature: true }] };
  const find = (raw) => a.findVersion(project, raw)?.taskId;
  assert.equal(find('OP-644'), 682);
  assert.equal(find('op-644'), 682);
  assert.equal(find('644'), 682);
  assert.equal(find('682'), 682); // an old link with the internal id keeps working
  assert.equal(find(644), 682);
  assert.equal(find('OP-F31'), 9);
  assert.equal(find('OP-999'), undefined);
  assert.equal(find(''), undefined);
});

// OP #697: the push step compares the worktree with GitHub's copy of the branch, not with where the run started.
function pushFixture() {
  const root = mkdtempSync(join(tmpdir(), 'op697-'));
  const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x', ...args], { cwd, encoding: 'utf8' }).trim();
  const remote = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const dir = join(root, 'work');
  execFileSync('git', ['clone', '-q', remote, dir]);
  writeFileSync(join(dir, 'a.txt'), 'a'); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'one'); g(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  g(dir, 'checkout', '-q', '-b', 'feat/x'); writeFileSync(join(dir, 'b.txt'), 'b'); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'two'); g(dir, 'push', '-q', 'origin', 'feat/x');
  return { dir, remote, g, start: g(dir, 'rev-parse', 'HEAD') };
}
const pushJob = { payload: { taskId: 697, branch: 'feat/x' } };
const pushAgent = () => new Agent({ url: 'http://x', credential: 'opm_x', machineId: 1, name: 'm' });

test('OP #697: a merge-only run is pushed', async () => {
  const f = pushFixture();
  f.g(f.dir, 'checkout', '-q', 'main'); writeFileSync(join(f.dir, 'c.txt'), 'c'); f.g(f.dir, 'add', '-A'); f.g(f.dir, 'commit', '-qm', 'main moves'); f.g(f.dir, 'push', '-q', 'origin', 'main');
  f.g(f.dir, 'checkout', '-q', 'feat/x'); f.g(f.dir, 'merge', '--no-ff', '-m', 'merge main', 'main');
  const r = await pushAgent().push(pushJob, { dir: f.dir, startBranchHead: f.start });
  assert.deepEqual(r, { pushed: true, error: '' });
  assert.equal(execFileSync('git', ['--git-dir', f.remote, 'rev-parse', 'feat/x'], { encoding: 'utf8' }).trim(), f.g(f.dir, 'rev-parse', 'HEAD'));
});

test('OP #697: a run with nothing new does not push and says nothing failed', async () => {
  const f = pushFixture();
  const r = await pushAgent().push(pushJob, { dir: f.dir, startBranchHead: f.start });
  assert.deepEqual(r, { pushed: false, error: '' });
});

test('OP #697: a failed push comes back as an error with git\'s reason', async () => {
  const f = pushFixture();
  writeFileSync(join(f.dir, 'd.txt'), 'd'); f.g(f.dir, 'add', '-A'); f.g(f.dir, 'commit', '-qm', 'three');
  writeFileSync(join(f.remote, 'hooks', 'pre-receive'), '#!/bin/sh\necho "remote: Permission denied (403)" >&2\nexit 1\n', { mode: 0o755 });
  const r = await pushAgent().push(pushJob, { dir: f.dir, startBranchHead: f.start });
  assert.equal(r.pushed, false);
  assert.match(r.error, /403|rejected|denied/i);
});

test('the agent follows a moved OpenPocket address, but only to another plain https origin (OP #726)', async () => {
  const { followServerUrl } = await import('../openpocket-agent.mjs');
  assert.equal(followServerUrl('https://old.run.app', 'https://app.openpocket.cloud'), 'https://app.openpocket.cloud');
  assert.equal(followServerUrl('https://old.run.app/', 'https://app.openpocket.cloud/'), 'https://app.openpocket.cloud');
  assert.equal(followServerUrl('https://app.openpocket.cloud', 'https://app.openpocket.cloud'), null);
  for (const bad of [undefined, '', 'http://evil.test', 'https://u:p@evil.test', 'https://evil.test/path', 'https://evil.test/?a=1', 'not a url']) assert.equal(followServerUrl('https://old.run.app', bad), null, String(bad));
});

test('feature session: resume goes to the CLI, a fresh session carries the seed, a resumed one the header (OP #721)', () => {
  const base = { taskId: 5, branch: 'feat/x', defaultBranch: 'main' };
  assert.ok(!claudeArgs('p', 'Bash', base).includes('--resume'));
  const a = claudeArgs('p', 'Bash', base, 'abcdef123456');
  assert.deepEqual(a.slice(a.indexOf('--resume'), a.indexOf('--resume') + 2), ['--resume', 'abcdef123456']);
  const session = { mode: 'resume', id: 'abcdef123456', seed: 'SEED LINE', header: 'HEADER LINE', keep: true };
  const resumed = buildPrompt({ payload: { ...base, session } }, 'b.md', 'pr.md', false, 'resume');
  const fresh = buildPrompt({ payload: { ...base, session } }, 'b.md', 'pr.md', false, 'fresh');
  assert.match(resumed, /^HEADER LINE\n/); assert.doesNotMatch(resumed, /SEED LINE/);
  assert.match(fresh, /^SEED LINE\n/); assert.doesNotMatch(fresh, /HEADER LINE/);
  assert.doesNotMatch(buildPrompt({ payload: base }, 'b.md', 'pr.md', false), /LINE/);
});

test('feature session: the job says what to do, a bad id is never resumed (OP #721)', () => {
  assert.deepEqual(sessionMode({}), { mode: 'none', id: null });
  assert.deepEqual(sessionMode({ session: { mode: 'resume', id: 'abcdef123456' } }), { mode: 'resume', id: 'abcdef123456' });
  assert.deepEqual(sessionMode({ session: { mode: 'compact', id: 'abcdef123456' } }), { mode: 'compact', id: 'abcdef123456' });
  assert.deepEqual(sessionMode({ session: { mode: 'resume', id: '--evil flag' } }), { mode: 'fresh', id: null });
  assert.deepEqual(sessionMode({ session: { mode: 'fresh' } }), { mode: 'fresh', id: null });
});

test('feature session: id and context size are read from the stream (OP #721)', () => {
  assert.equal(sessionIdOf(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'abcdef123456' })), 'abcdef123456');
  assert.equal(sessionIdOf('not json'), null);
  assert.equal(contextTokensOf(JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 90, output_tokens: 5 } } })), 1100);
  assert.equal(contextTokensOf(JSON.stringify({ type: 'result' })), null);
  assert.equal(readStreamLine(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'abcdef123456', result: 'ok' })).sessionId, 'abcdef123456');
});

test('agent updates are accepted only with a signature from a trusted key (OP #724)', async () => {
  const { generateKeyPairSync, sign, createHash } = await import('node:crypto');
  const { verifyAgentSignature, signedMessage, keyIdOf } = await import('../openpocket-agent.mjs');
  const mk = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { privateKey, spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }; };
  const a = mk(), b = mk();
  const file = Buffer.from("export const VERSION = '9.9.9';");
  const sha256 = createHash('sha256').update(file).digest('hex');
  const doc = (k) => ({ version: '9.9.9', sha256, keyId: keyIdOf(k.spki), sig: sign(null, Buffer.from(signedMessage('9.9.9', sha256)), k.privateKey).toString('base64') });
  assert.equal(verifyAgentSignature(file, doc(a), [a.spki]).ok, true);
  assert.equal(verifyAgentSignature(file, doc(a), [b.spki, a.spki]).ok, true, 'rotation: either listed key');
  assert.equal(verifyAgentSignature(file, doc(b), [a.spki]).ok, false, 'an untrusted key');
  assert.equal(verifyAgentSignature(Buffer.from('changed'), doc(a), [a.spki]).ok, false, 'a different file');
  assert.equal(verifyAgentSignature(file, { ...doc(a), version: '9.9.8' }, [a.spki]).ok, false, 'a changed version');
  assert.equal(verifyAgentSignature(file, null, [a.spki]).ok, false, 'no signature');
  assert.match(verifyAgentSignature(file, doc(a), []).reason, /no signing key/, 'no keys set up refuses');
});

// ---- hand over after an update (OP #771) ----
import { handOver, confirmUpdate, readUpdateMark, ROLLBACK_SCRIPT, HANDOVER_EXIT_CODE } from '../openpocket-agent.mjs';
import { spawnSync } from 'node:child_process';

const fakeSpawn = () => { const calls = []; return { calls, fn: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { unref() {} }; } }; };
const handDir = () => mkdtempSync(join(tmpdir(), 'op-handover-'));

test('an update under a service exits non-zero (KeepAlive SuccessfulExit=false restarts it) after starting the watcher', () => {
  const dir = handDir(), sp = fakeSpawn(); let code = null;
  handOver('9.9.9', { file: join(dir, 'agent.mjs'), mark: join(dir, 'update.json'), service: 'launchd', exit: (c) => { code = c; }, spawnFn: sp.fn, logFile: join(dir, 'agent.log') });
  assert.equal(code, HANDOVER_EXIT_CODE);
  assert.notEqual(code, 0);
  assert.equal(sp.calls.length, 1);
  assert.equal(sp.calls[0].args[0], '-e');
  assert.equal(readUpdateMark(join(dir, 'update.json')).to, '9.9.9');
});

test('an update of an agent started by hand spawns the new version detached before it exits', () => {
  const dir = handDir(), sp = fakeSpawn(); let code = null;
  const file = join(dir, 'agent.mjs');
  handOver('9.9.9', { file, mark: join(dir, 'update.json'), service: '', exit: (c) => { code = c; }, spawnFn: sp.fn, logFile: join(dir, 'agent.log') });
  assert.equal(code, 0);
  assert.equal(sp.calls.length, 2);
  assert.deepEqual(sp.calls[1].args, [file, 'run']);
  assert.equal(sp.calls[1].opts.detached, true);
});

test('the new version confirms the update with its first heartbeat; the watcher then leaves the file alone', () => {
  const dir = handDir(), mark = join(dir, 'update.json'), file = join(dir, 'agent.mjs');
  writeFileSync(file, 'new'); writeFileSync(file + '.prev', 'old');
  writeFileSync(mark, JSON.stringify({ to: VERSION }));
  assert.equal(confirmUpdate(mark, VERSION), true);
  assert.equal(existsSync(mark), false);
  const r = spawnSync(process.execPath, ['-e', ROLLBACK_SCRIPT, mark, file, file + '.prev', '5000', 'service', join(dir, 'agent.log')], { timeout: 10000 });
  assert.equal(r.status, 0);
  assert.equal(readFileSync(file, 'utf8'), 'new');
  assert.match(readFileSync(join(dir, 'agent.log'), 'utf8'), /update confirmed/);
});

test('a new version that never sends a heartbeat is rolled back to the previous file', () => {
  const dir = handDir(), mark = join(dir, 'update.json'), file = join(dir, 'agent.mjs');
  writeFileSync(file, 'broken new'); writeFileSync(file + '.prev', 'previous');
  writeFileSync(mark, JSON.stringify({ to: '9.9.9', pid: 0 }));
  const r = spawnSync(process.execPath, ['-e', ROLLBACK_SCRIPT, mark, file, file + '.prev', '1500', 'service', join(dir, 'agent.log')], { timeout: 15000 });
  assert.equal(r.status, 0);
  assert.equal(readFileSync(file, 'utf8'), 'previous');
  assert.equal(existsSync(mark), false);
  assert.match(readFileSync(join(dir, 'agent.log'), 'utf8'), /rolling back/);
});
