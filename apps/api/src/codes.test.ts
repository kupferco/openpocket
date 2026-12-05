import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCode, issueCode, memoryCodeStore, CODE_TTL_MS } from './codes.js';
import { confirmWithPhone, codeSent } from './service.js';
import { sendCodePush } from './notify.js';
import { config } from './config.js';

const issue = async (store = memoryCodeStore(), key = 'prod:1:2:abc', now?: number) => {
  let sent = '';
  const r = await issueCode(key, async (c) => void (sent = c), store, now);
  return { store, r, sent };
};

test('a code is single use and only the right one passes', async () => {
  const { store, sent } = await issue();
  assert.match(sent, /^\d{4}$/);
  assert.equal(await checkCode('prod:1:2:abc', sent, store), 'ok');
  assert.equal(await checkCode('prod:1:2:abc', sent, store), 'none');
});

test('a code is tied to its key', async () => {
  const { store, sent } = await issue();
  assert.notEqual(await checkCode('prod:1:2:other-commit', sent, store), 'ok');
});

test('a code expires after five minutes', async () => {
  const t0 = 1_000_000;
  const { store, sent } = await issue(undefined, 'k', t0);
  assert.equal(await checkCode('k', sent, store, t0 + CODE_TTL_MS + 1), 'expired');
  assert.equal(await checkCode('k', sent, store, t0 + 1), 'none');
});

test('three wrong tries cancel the code, even for the right one after', async () => {
  const { store, sent } = await issue();
  const wrong = sent === '0000' ? '1111' : '0000';
  assert.equal(await checkCode('prod:1:2:abc', wrong, store), 'wrong');
  assert.equal(await checkCode('prod:1:2:abc', wrong, store), 'wrong');
  assert.equal(await checkCode('prod:1:2:abc', wrong, store), 'locked');
  assert.equal(await checkCode('prod:1:2:abc', sent, store), 'locked');
});

test('asking for a new code cannot reset the wrong-try count', async () => {
  const { store, sent } = await issue();
  const wrong = sent === '0000' ? '1111' : '0000';
  for (let i = 0; i < 3; i++) await checkCode('prod:1:2:abc', wrong, store);
  const again = await issue(store);
  assert.deepEqual(again.r, { ok: false, reason: 'locked' });
});

test('a failed send leaves no usable code', async () => {
  const store = memoryCodeStore();
  const r = await issueCode('k', async () => { throw new Error('down'); }, store);
  assert.deepEqual(r, { ok: false, reason: 'send_failed' });
  assert.equal(await store.get('k'), undefined);
});

export function decodeTitle(h: string): string {
  const m = /^=\?UTF-8\?B\?(.*)\?=$/.exec(h);
  return m ? Buffer.from(m[1]!, 'base64').toString('utf8') : h;
}

test('the tool answer never contains the code; the push does', async (t) => {
  const pushes: { url: string; headers: Record<string, string>; body: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: { headers: Record<string, string>; body: string }) => {
    pushes.push({ url, headers: init.headers, body: init.body });
    return new Response('ok', { status: 200 });
  });
  const cfg = config as { ntfyTopic?: string; ntfyToken?: string };
  cfg.ntfyTopic = 'secret-topic';
  cfg.ntfyToken = 'tk_1';
  const store = memoryCodeStore();
  const what = { subject: { project: 'Shop', taskId: 3, taskTitle: 'Fix' }, body: 'Approve a prod deploy\nhttps://github.com/x/y/pull/1', link: 'https://github.com/x/y/pull/1' };
  const first = await confirmWithPhone('k1', undefined, what, 'nothing was deployed.', store);
  assert.equal(first, codeSent());
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0]!.headers.Authorization, 'Bearer tk_1');
  assert.ok(pushes[0]!.url.endsWith('/secret-topic'));
  const title = decodeTitle(pushes[0]!.headers.Title!);
  assert.match(title, /^OP-3 Shop: Code: \d{4}$/);
  assert.match(pushes[0]!.body, /prod deploy/);
  const code = /Code: (\d{4})/.exec(title)![1]!;
  assert.doesNotMatch(first!, /\d{4}/);

  const wrong = code === '0000' ? '1111' : '0000';
  const bad = await confirmWithPhone('k1', wrong, what, 'nothing was deployed.', store);
  assert.doesNotMatch(bad!, new RegExp(code));
  assert.equal(await confirmWithPhone('k1', code, what, 'nothing was deployed.', store), null);
  // used once: the same code now sends a fresh one instead of passing
  assert.notEqual(await confirmWithPhone('k1', code, what, 'nothing was deployed.', store), null);
});

test('if ntfy fails the action is refused and no code is shown', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('no', { status: 500 }));
  (config as { ntfyTopic?: string }).ntfyTopic = 'secret-topic';
  const store = memoryCodeStore();
  const out = await confirmWithPhone('k2', undefined, { subject: { project: 'P' }, body: 'b' }, 'nothing was deployed.', store);
  assert.match(out!, /couldn't send the code/);
  assert.doesNotMatch(out!, /\d{4}/);
  assert.equal(await store.get('k2'), undefined);
});

test('no ntfy topic means the push throws', async () => {
  (config as { ntfyTopic?: string }).ntfyTopic = undefined;
  await assert.rejects(sendCodePush('t', 'b'));
});
