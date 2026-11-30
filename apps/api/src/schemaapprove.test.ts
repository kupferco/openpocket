import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { memoryCodeStore, CODE_TTL_MS } from './codes.js';
import { pool } from './db.js';
import { config } from './config.js';
import { approveSchemaWeb, requestSchemaCode, schemaApprovalView } from './service.js';

const now = new Date();
const PLAN = 'ALTER TABLE purchase_evidence ADD COLUMN position integer;';

interface World { dispatches: { url: string; body: string }[]; pushes: string[]; approved: boolean; taskRounds: string[] }

function world(t: TestContext, o: { enhanced?: boolean; schemaWait?: 'prod' | 'staging' | null; plan?: string } = {}): World {
  const before = config.allowedOwners;
  config.allowedOwners = ['o'];
  t.after(() => { config.allowedOwners = before; });
  const w: World = { dispatches: [], pushes: [], approved: false, taskRounds: [] };
  const task = {
    id: '7', project_id: '1', project_slug: 'hk', project_name: 'Demo Ledger', project_repo: 'o/hk', title: 'Evidence',
    branch: 'feat/e', state: 'merged', prod_state: 'schema', deploy_sha: 'abc', pr_url: 'https://github.com/o/hk/pull/9',
    schema_wait: o.schemaWait === undefined ? 'prod' : o.schemaWait, round_count: 0, followups: [], depends_on: [],
    run_active: false, created_at: now, updated_at: now,
  };
  const project = {
    id: '1', slug: 'hk', name: 'Demo Ledger', repo_owner: 'o', repo_name: 'hk', default_branch: 'main', enabled: true, has_preview: true,
    web_search: false, prod_approval: 'github_approval', enhanced_security: !!o.enhanced, auto_deploy: false, prod_window_seconds: 10, created_at: now,
  };
  const wait = { id: '3', project_id: '1', env: 'prod', sha: 'abc', plan: o.plan ?? PLAN, plan_hash: 'hash1', run_url: 'https://x/run', created_at: now };
  t.mock.method(pool, 'query', async (sql: string, params?: unknown[]) => {
    if (/FROM tasks t/.test(sql)) return { rows: [task] };
    if (/FROM schema_waits/.test(sql)) return { rows: [{ ...wait, approved_at: w.approved ? now : null }] };
    if (/UPDATE schema_waits SET approved_at/.test(sql)) { w.approved = true; return { rows: [] }; }
    if (/FROM projects/.test(sql)) return { rows: [project] };
    if (/INSERT INTO task_rounds/.test(sql)) { w.taskRounds.push(String(params?.[1])); return { rows: [] }; }
    return { rows: [], rowCount: 0 };
  });
  (config as { environment: string }).environment = 'production';
  (config as { ntfyTopic?: string }).ntfyTopic = 'topic';
  t.mock.method(globalThis, 'fetch', async (url: string, init: { body?: string; headers?: Record<string, string> }) => {
    if (String(url).includes('/dispatches')) { w.dispatches.push({ url: String(url), body: String(init.body) }); return new Response(null, { status: 204 }); }
    if (String(url).includes('ntfy') || init.headers?.Title !== undefined) { w.pushes.push(JSON.stringify(init.headers)); return new Response('ok'); }
    return new Response('{}', { status: 200 });
  });
  return w;
}

test('the button state: only a task with a waiting change has an approval to show', async (t) => {
  world(t, { schemaWait: null });
  assert.equal(await schemaApprovalView(7), null);
  assert.deepEqual(await requestSchemaCode(7, memoryCodeStore()), { ok: false, text: 'Nothing is waiting for a database change on that task.' });
  assert.deepEqual(await approveSchemaWeb(7, '1234', memoryCodeStore()), { ok: false, text: 'Nothing is waiting for a database change on that task.' });
});

test('the sheet says what the change does, the environment and whether data is lost', async (t) => {
  world(t);
  const v = await schemaApprovalView(7);
  assert.equal(v?.envLabel, 'production');
  assert.equal(v?.loosesData, false);
  assert.match(v!.lines.join(' '), /position/);
  assert.match(v!.lines.join(' '), /purchase_evidence/);
  assert.equal(v?.filesUrl, 'https://github.com/o/hk/pull/9/files');
  world(t, { plan: 'DROP TABLE old_things;' });
  const bad = await schemaApprovalView(7);
  assert.equal(bad?.loosesData, true);
});

test('a wrong code is refused and nothing is dispatched', async (t) => {
  const w = world(t);
  const store = memoryCodeStore();
  const r = await requestSchemaCode(7, store);
  assert.ok(r.ok && r.code && /^\d{4}$/.test(r.code));
  const wrong = r.ok && r.code === '0000' ? '1111' : '0000';
  const res = await approveSchemaWeb(7, wrong, store);
  assert.equal(res.ok, false);
  assert.match(res.text, /didn't match/);
  assert.equal(w.dispatches.length, 0);
});

test('an expired code is refused', async (t) => {
  const w = world(t);
  const store = memoryCodeStore();
  const r = await requestSchemaCode(7, store);
  assert.ok(r.ok && r.code);
  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + CODE_TTL_MS + 1000);
  const res = await approveSchemaWeb(7, (r as { code: string }).code, store);
  assert.equal(res.ok, false);
  assert.match(res.text, /expired/);
  assert.equal(w.dispatches.length, 0);
});

test('the right code continues the deploy with the plan hash, once', async (t) => {
  const w = world(t);
  const store = memoryCodeStore();
  const r = await requestSchemaCode(7, store);
  const code = (r as { code: string }).code;
  const ok = await approveSchemaWeb(7, code, store);
  assert.equal(ok.ok, true);
  assert.equal(w.dispatches.length, 1);
  assert.match(w.dispatches[0]!.url, /workflows\/deploy\.yml\/dispatches/);
  assert.deepEqual(JSON.parse(w.dispatches[0]!.body), { ref: 'main', inputs: { approve_schema: 'hash1' } });
  assert.equal(w.approved, true);
  // The same code does not work twice.
  assert.equal((await approveSchemaWeb(7, code, store)).ok, false);
});

test('a new code replaces the old one', async (t) => {
  const w = world(t);
  const store = memoryCodeStore();
  const a = (await requestSchemaCode(7, store)) as { code: string };
  let b = (await requestSchemaCode(7, store)) as { code: string };
  for (let i = 0; i < 20 && b.code === a.code; i++) b = (await requestSchemaCode(7, store)) as { code: string };
  if (a.code !== b.code) assert.equal((await approveSchemaWeb(7, a.code, store)).ok, false);
  assert.equal((await approveSchemaWeb(7, b.code, store)).ok, true);
  assert.equal(w.dispatches.length, 1);
});

test('enhanced security ON: the code goes to the phone and never comes back to the web page', async (t) => {
  const w = world(t, { enhanced: true });
  const store = memoryCodeStore();
  const r = await requestSchemaCode(7, store);
  assert.ok(r.ok && r.sent && r.code === null);
  assert.doesNotMatch(r.text, /\d{4}/);
  assert.equal(w.pushes.length, 1);
  assert.equal((await approveSchemaWeb(7, '0000', store)).ok, false);
  assert.equal(w.dispatches.length, 0);
});

test('three wrong codes cancel it', async (t) => {
  const w = world(t);
  const store = memoryCodeStore();
  const r = (await requestSchemaCode(7, store)) as { code: string };
  const wrong = r.code === '0000' ? '1111' : '0000';
  for (let i = 0; i < 3; i++) await approveSchemaWeb(7, wrong, store);
  const res = await approveSchemaWeb(7, r.code, store);
  assert.equal(res.ok, false);
  assert.equal(w.dispatches.length, 0);
});
