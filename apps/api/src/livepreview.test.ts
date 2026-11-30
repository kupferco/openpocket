import { test } from 'node:test';
import assert from 'node:assert/strict';
import { livePreview, signLiveToken, tunnelOf, verifyLiveToken, NO_LIVE } from './livepreview.js';
import { SYNC_SCRIPT } from './syncscript.js';
import { WORKFLOW } from './onboard.js';
import { installScript } from './installscript.js';

const KEY = 'f'.repeat(64);
const up = { tunnel: { state: 'up', hostname: 'm1-abc.example.com', mode: 'named' }, previews: { 7: { state: 'up' } } };
const base = { taskId: 7, machineId: 1, allowApp: true, status: 'online' as const, key: KEY, load: up as Record<string, unknown> };

test('the live preview button is on only while the tunnel and the dev server are up', () => {
  const l = livePreview(base);
  assert.equal(l.state, 'up');
  assert.match(l.url!, /^https:\/\/m1-abc\.example\.com\/\?op_token=/);
  const down = (patch: object) => livePreview({ ...base, ...patch });
  assert.match(down({ allowApp: false }).reason!, /switched off/);
  assert.match(down({ status: 'offline' }).reason!, /asleep or offline/);
  assert.match(down({ load: { ...up, tunnel: { state: 'starting' } } }).reason!, /starting/);
  assert.match(down({ load: { ...up, tunnel: { state: 'down', reason: 'The tunnel stopped (exit 1)' } } }).reason!, /stopped/);
  assert.match(down({ load: { ...up, previews: {} } }).reason!, /not running for this task/);
  assert.equal(down({ load: { ...up, previews: { 7: { state: 'down', reason: 'The dev server stopped.' } } } }).reason, 'The dev server stopped.');
  assert.equal(down({ load: null }).available, true);
  assert.equal(down({ load: null }).state, 'down');
  assert.equal(NO_LIVE.available, false);
});

test('the link is signed, short-lived and bound to a machine and a task', () => {
  const now = 1_000_000;
  const l = livePreview({ ...base, now });
  const token = new URL(l.url!).searchParams.get('op_token')!;
  assert.deepEqual(verifyLiveToken(KEY, token, now), { m: 1, t: 7, exp: now + 600_000 });
  assert.equal(verifyLiveToken(KEY, token, now + 600_001), null);
  assert.equal(verifyLiveToken('x'.repeat(64), token, now), null);
  assert.equal(verifyLiveToken(KEY, token.slice(0, -2) + 'xx', now), null);
  assert.equal(verifyLiveToken(KEY, signLiveToken(KEY, { m: 1, t: 7, exp: now - 1 }), now), null);
});

test('a heartbeat tunnel report is read defensively', () => {
  assert.equal(tunnelOf(null), null);
  assert.equal(tunnelOf({ tunnel: { state: 'weird' } })!.state, 'down');
  assert.equal(tunnelOf({ tunnel: { state: 'up', hostname: 'h', mode: 'quick' } })!.mode, 'quick');
});

test('the workflow and the agent run the same sync script', () => {
  assert.ok(WORKFLOW.includes('openpocket-sync.sh'));
  assert.ok(WORKFLOW.includes(SYNC_SCRIPT.split('\n')[2]!.trim()));
  // The merge logic lives only in the script, not in a second copy in the workflow.
  assert.equal(WORKFLOW.split('git merge --no-edit -Xignore-space-change').length, 2);
  assert.ok(!/\$\{\{/.test(SYNC_SCRIPT), 'the shared script takes environment variables, no workflow expressions');
});

test('the install command downloads the agent from this OpenPocket and pairs', () => {
  const s = installScript('https://op.example.com');
  assert.match(s, /runner\/agent\.mjs/);
  assert.match(s, /pair --url "https:\/\/op\.example\.com" --code "\$CODE"/);
});
