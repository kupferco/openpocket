import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryCodeStore } from './codes.js';
import { confirmAction, codeSent } from './service.js';
import { canSetEnhancedSecurity } from './projects.js';
import { formatTitle, pushBody } from './notify.js';
import { config } from './config.js';
import type { Project } from './repos/projects.js';

const project = (enhancedSecurity: boolean) => ({ id: 1, name: 'Shop', enhancedSecurity }) as Project;
const what = { subject: { project: 'Shop', taskId: 3, taskTitle: 'Fix' }, body: 'Approve' };

function capture(t: import('node:test').TestContext) {
  const pushes: { headers: Record<string, string> }[] = [];
  t.mock.method(globalThis, 'fetch', async (_u: string, init: { headers: Record<string, string> }) => {
    pushes.push({ headers: init.headers });
    return new Response('ok');
  });
  (config as { ntfyTopic?: string }).ntfyTopic = 'topic';
  return pushes;
}

test('enhanced security OFF: the code is in the reply and nothing is pushed', async (t) => {
  const pushes = capture(t);
  const first = await confirmAction(project(false), 'k', undefined, what, 'deploy to prod', 'nothing was deployed.');
  assert.ok(!first.ok && first.ask);
  const digits = /code (\d) (\d) (\d) (\d)/.exec((first as { line: string }).line)!;
  assert.equal(pushes.length, 0);
  const code = digits.slice(1).join('');
  assert.deepEqual(await confirmAction(project(false), 'k', code, what, 'deploy to prod', 'nothing was deployed.'), { ok: true });
  const bad = await confirmAction(project(false), 'k', code === '0000' ? '1111' : '0000', what, 'deploy to prod', 'nothing was deployed.');
  assert.ok(!bad.ok);
});

test('enhanced security ON: pushed to the phone, no digits in the reply', async (t) => {
  const pushes = capture(t);
  const store = memoryCodeStore();
  const first = await confirmAction(project(true), 'k', undefined, what, 'deploy to prod', 'nothing was deployed.', store);
  assert.ok(!first.ok && first.ask);
  const line = (first as { line: string }).line;
  assert.ok(line.includes(codeSent()));
  assert.doesNotMatch(line, /\d/);
  assert.equal(pushes.length, 1);
  const bad = await confirmAction(project(true), 'k', '0000', what, 'deploy to prod', 'nothing was deployed.', store);
  assert.ok(!bad.ok && !bad.ask);
  assert.doesNotMatch((bad as { message: string }).message, /\d{4}/);
});

test('MCP can switch enhanced security on but never off', () => {
  assert.equal(canSetEnhancedSecurity(true, 'mcp'), null);
  assert.match(canSetEnhancedSecurity(false, 'mcp')!, /web app/);
  assert.equal(canSetEnhancedSecurity(false, 'web'), null);
});

test('every task notification starts with the task number and project', () => {
  const statuses = ['Preview ready', 'Preview updated', 'Ready for review', 'Send back to fix', 'No changes', 'Failed to push', 'Follow-up updated', 'Database change waiting', 'Do it', 'Live in production', 'Deploy failed', 'Code: 1234'];
  for (const s of statuses) {
    const title = formatTitle({ project: 'Demo Ledger', taskId: 15, taskTitle: 'purchase evidence storage' }, s);
    assert.equal(title, `OP-15 Demo Ledger: ${s}`);
  }
  assert.equal(formatTitle({ project: 'Shop' }, 'Deploy failed'), 'Shop — Deploy failed');
});

test('push bodies are one sentence and a short next step', () => {
  assert.equal(pushBody('The preview is ready.', 'Check the preview, then deploy.'), 'The preview is ready.\nCheck the preview, then deploy.');
  assert.equal(pushBody('  Done.\n\nMore  '), 'Done. More');
});

test('the web deploy button needs no code, in either mode; the MCP path still does', async () => {
  for (const on of [false, true]) {
    const web = await confirmAction(project(on), 'prod:1:2:abc', undefined, { subject: { project: 'Shop', taskId: 2, taskTitle: 'T' }, body: 'x' }, 'deploy to prod', 'nothing was deployed.', memoryCodeStore(), 'web');
    assert.deepEqual(web, { ok: true });
  }
  const off = await confirmAction(project(false), 'prod:1:2:abc', undefined, { subject: { project: 'Shop', taskId: 2, taskTitle: 'T' }, body: 'x' }, 'deploy to prod', 'nothing was deployed.', memoryCodeStore());
  assert.equal(off.ok, false);
  assert.match((off as { line: string }).line, /code \d \d \d \d/);
});

test('the admin deploy route goes through the web path and returns no code text', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./routes/admin.ts', import.meta.url), 'utf8');
  assert.match(src, /deployToProdWeb\(id, after, /);
  const svc = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
  assert.match(svc, /deployToProd\(taskId, undefined, false, 'web', waitFor, criterion\)/);
  assert.doesNotMatch(src, /needsCode|CODE_SENT|codeSent/);
});
