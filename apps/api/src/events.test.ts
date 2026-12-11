import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { normaliseGithub, EVENT_TYPES, TASK_EVENTS, type TaskEvent } from './events.js';
import { recordEvent, type EventStore, type IntakeDeps } from './eventintake.js';
import { handlers, type EventActions, type TaskLite } from './eventhandlers.js';
import { validSignature } from './ghsignature.js';
import { stageOfRun, stageWithoutRun, pickRun, type DeployRun } from './proddeploy.js';
import { summarizeRuns } from './github.js';

const NOW = '2026-11-20T10:00:00Z';
const repository = { full_name: 'o/app', default_branch: 'main' };
const repo = { owner: 'o', name: 'app' };

// ---- a world: in-memory store + recording actions ----
function world(tasks: Record<number, TaskLite & { branch: string }>) {
  const log: string[] = [];
  const rows: { ev: TaskEvent; taskId: number | null; handled: boolean; key: string | null }[] = [];
  const store: EventStore = {
    async insert(ev, taskId) {
      const key = ev.key ?? null;
      const hit = key ? rows.findIndex((r) => r.key === key) : -1;
      if (hit >= 0) return { id: hit, dup: rows[hit]!.handled };
      rows.push({ ev, taskId, handled: false, key });
      return { id: rows.length - 1, dup: false };
    },
    async markHandled(id, _r, ok = true) { rows[id]!.handled = ok; },
  };
  const actions: EventActions = {
    task: async (id) => tasks[id] ?? null,
    awaitingProd: async () => Object.values(tasks).filter((t) => t.state === 'merged' && t.prodState !== 'live'),
    runFinished: async (id) => { log.push(`runFinished:${id}`); tasks[id]!.runActive = false; },
    reconcileRun: async (id) => { log.push(`reconcileRun:${id}`); tasks[id]!.runActive = false; tasks[id]!.state = 'failed'; return true; },
    markMerged: async (id) => { log.push(`markMerged:${id}`); tasks[id]!.state = 'merged'; tasks[id]!.prodState = 'deploying'; },
    refresh: async (id) => { log.push(`refresh:${id}`); },
    reconcileProd: async (id) => { log.push(`reconcileProd:${id}`); },
    previewReady: async (id) => { log.push(`preview:${id}`); },
    chainTaskLive: async (id) => { log.push(`release:${id}`); return 'chain'; },
    deployReported: async () => { log.push('deployReported'); },
  };
  const deps: IntakeDeps<EventActions> = {
    store, handlers, actions,
    resolveTask: async (ev) => Object.entries(tasks).find(([, t]) => t.branch === ev.branch)?.[0] ? Number(Object.entries(tasks).find(([, t]) => t.branch === ev.branch)![0]) : null,
  };
  return { log, rows, deps };
}
const task = (over: Partial<TaskLite & { branch: string }> = {}) => ({ id: 1, state: 'pr_open', prodState: null, runActive: false, branch: 'feat/x', ...over });

const run = (over: Record<string, unknown>) => ({ repository, workflow_run: { id: 7, head_branch: 'feat/x', head_sha: 'abc1234', event: 'pull_request', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success', ...over } });

test('catalogue: every event type is documented and unique', () => {
  assert.equal(new Set(EVENT_TYPES).size, EVENT_TYPES.length);
  for (const e of TASK_EVENTS) assert.ok(e.id && e.handler && e.moves);
});

// ---- normalisers, one per event type ----
test('normalise: a PR merged into a release branch is not pr.merged (OP #730)', () => {
  const ev = normaliseGithub('pull_request', { action: 'closed', repository, pull_request: { number: 9, merged: true, base: { ref: 'release/69-x' }, head: { ref: 'feat/x' } } }, 'd2', NOW);
  assert.equal(ev?.type, 'pr.changed');
  const main = normaliseGithub('pull_request', { action: 'closed', repository, pull_request: { number: 9, merged: true, base: { ref: 'main' }, head: { ref: 'feat/x' } } }, 'd3', NOW);
  assert.equal(main?.type, 'pr.merged');
});

test('normalise: pull_request closed+merged is pr.merged with the merge sha', () => {
  const ev = normaliseGithub('pull_request', { action: 'closed', repository, pull_request: { number: 9, merged: true, merge_commit_sha: 'mmm1111', head: { ref: 'feat/x' } } }, 'd1', NOW);
  assert.equal(ev?.type, 'pr.merged');
  assert.equal(ev?.type === 'pr.merged' && ev.mergeSha, 'mmm1111');
  assert.equal(ev?.key, 'gh:d1');
});
test('normalise: pull_request otherwise is pr.changed (closed flag)', () => {
  const ev = normaliseGithub('pull_request', { action: 'closed', repository, pull_request: { number: 9, merged: false, head: { ref: 'feat/x' } } }, null, NOW);
  assert.equal(ev?.type, 'pr.changed');
  assert.equal(ev?.type === 'pr.changed' && ev.closed, true);
});
test('normalise: task workflow run ending is agent.run_ended, a running one is nothing', () => {
  const p = run({ path: '.github/workflows/openpocket.yml', conclusion: 'cancelled' });
  const ev = normaliseGithub('workflow_run', p, 'd', NOW);
  assert.equal(ev?.type, 'agent.run_ended');
  assert.equal(ev?.type === 'agent.run_ended' && ev.run.conclusion, 'cancelled');
  assert.equal(normaliseGithub('workflow_run', run({ path: '.github/workflows/openpocket.yml', status: 'in_progress', conclusion: null }), 'd', NOW), null);
});
test('normalise: a workflow run on a branch is checks.changed; on main it is deploy.observed', () => {
  assert.equal(normaliseGithub('workflow_run', run({}), 'd', NOW)?.type, 'checks.changed');
  assert.equal(normaliseGithub('workflow_run', run({ head_branch: 'main', event: 'push' }), 'd', NOW)?.type, 'deploy.observed');
});
test('normalise: check_suite and deployment_status', () => {
  assert.equal(normaliseGithub('check_suite', { repository, check_suite: { head_branch: 'feat/x', head_sha: 'a', status: 'completed', conclusion: 'success' } }, 'd', NOW)?.type, 'checks.changed');
  assert.equal(normaliseGithub('check_suite', { repository, check_suite: { head_branch: 'main', head_sha: 'a' } }, 'd', NOW)?.type, 'deploy.observed');
  assert.equal(normaliseGithub('deployment_status', { repository, deployment: { sha: 'abc1234' } }, 'd', NOW)?.type, 'deploy.observed');
  assert.equal(normaliseGithub('star', { repository }, 'd', NOW), null);
  assert.equal(normaliseGithub('workflow_run', {}, 'd', NOW), null);
});
test('signature: valid, wrong and missing', () => {
  const body = Buffer.from('{"a":1}');
  const sig = 'sha256=' + createHmac('sha256', 's3').update(body).digest('hex');
  assert.ok(validSignature('s3', body, sig));
  assert.ok(!validSignature('other', body, sig));
  assert.ok(!validSignature('s3', body, undefined));
});

// ---- the intake ----
test('intake: stores first, resolves the task from the branch, dispatches, and drops a repeated delivery', async () => {
  const w = world({ 1: task() });
  const ev = normaliseGithub('workflow_run', run({}), 'dlv', NOW)!;
  const a = await recordEvent(ev, w.deps);
  assert.equal(a.taskId, 1);
  assert.equal(w.rows.length, 1);
  assert.ok(w.rows[0]!.handled);
  const b = await recordEvent(ev, w.deps);
  assert.equal(b.result, 'duplicate');
  assert.deepEqual(w.log, ['refresh:1']);
});
test('intake: a failing handler leaves the event stored and unhandled, so a redelivery runs it again', async () => {
  const w = world({ 1: task() });
  let fail = true;
  w.deps.actions.refresh = async () => { if (fail) throw new Error('boom'); };
  const ev = normaliseGithub('workflow_run', run({}), 'dlv', NOW)!;
  await assert.rejects(recordEvent(ev, w.deps), /boom/);
  assert.equal(w.rows.length, 1);
  fail = false;
  assert.notEqual((await recordEvent(ev, w.deps)).result, 'duplicate');
});

// ---- one test per event type's handler ----
const cb = { repo, at: NOW, source: 'workflow-callback' as const };
test('handler agent.finished runs the report; preview.ready and deploy.reported go through too', async () => {
  const w = world({ 1: task({ state: 'working', runActive: true }) });
  await recordEvent({ ...cb, type: 'agent.finished', taskId: 1, report: { outcome: 'success' } }, w.deps);
  await recordEvent({ ...cb, type: 'preview.ready', taskId: 1, url: 'https://p' }, w.deps);
  await recordEvent({ ...cb, type: 'deploy.reported', report: { env: 'prod' } }, w.deps);
  assert.deepEqual(w.log, ['runFinished:1', 'preview:1', 'deployReported']);
  assert.equal(w.rows.length, 3);
});
test('handler pr.changed and checks.changed refresh the task', async () => {
  const w = world({ 1: task() });
  await recordEvent({ type: 'pr.changed', source: 'github-webhook', at: NOW, repo, branch: 'feat/x', prNumber: 1, action: 'synchronize', closed: false }, w.deps);
  await recordEvent({ type: 'checks.changed', source: 'github-webhook', at: NOW, repo, branch: 'feat/x', status: 'completed', conclusion: 'failure' }, w.deps);
  assert.deepEqual(w.log, ['refresh:1', 'refresh:1']);
});
test('event for an unknown branch is stored and does nothing', async () => {
  const w = world({ 1: task() });
  const r = await recordEvent({ type: 'checks.changed', source: 'github-webhook', at: NOW, repo, branch: 'other', status: 'completed', conclusion: null }, w.deps);
  assert.equal(r.result, 'no task');
  assert.equal(w.rows.length, 1);
  assert.deepEqual(w.log, []);
});

// ---- the four cases ----
test('#380 rerun: checks are read by the latest attempt, so a green re-run replaces the failed attempt', () => {
  const failed = { id: 5, name: 'check', event: 'pull_request', status: 'completed', conclusion: 'failure', created_at: '2026-11-20T09:00:00Z', run_started_at: '2026-11-20T09:00:00Z' };
  const rerun = { ...failed, conclusion: 'success', run_attempt: 2, run_started_at: '2026-11-20T09:30:00Z' };
  assert.equal(summarizeRuns([failed, { id: 6, name: 'lint', event: 'pull_request', status: 'completed', conclusion: 'success', created_at: '2026-11-20T09:10:00Z' }]).failed.length, 1);
  assert.equal(summarizeRuns([failed, rerun, { id: 6, name: 'lint', event: 'pull_request', status: 'completed', conclusion: 'success', created_at: '2026-11-20T09:10:00Z' }]).failed.length, 0);
  // the rerun's webhook is a checks.changed event that reaches refresh
  const ev = normaliseGithub('workflow_run', run({ run_attempt: 2 }), 'rr', NOW);
  assert.equal(ev?.type, 'checks.changed');
});
test('#380 rerun of the prod deploy: the re-run of the same sha is picked and goes Live', () => {
  const old: DeployRun = { id: 1, url: 'u', status: 'completed', conclusion: 'failure', headSha: 'abc1234', event: 'push', createdAt: '2026-11-20T09:00:00Z' };
  const again: DeployRun = { ...old, conclusion: 'success', startedAt: '2026-11-20T09:40:00Z', attempt: 2 };
  assert.equal(stageOfRun(pickRun([again], 'abc1234', new Set(), '2026-11-20T09:20:00Z')!, false), 'live');
});
test('#391 skipped deploy goes Live; a docs-only merge waits briefly for a run before it does (#562)', () => {
  const skipped: DeployRun = { id: 1, url: 'u', status: 'completed', conclusion: 'skipped', headSha: 'abc1234', event: 'push', createdAt: NOW };
  assert.equal(stageOfRun(skipped, false), 'live');
  assert.equal(stageWithoutRun({ codeChanged: false, mergedAgeMs: 1000 }), 'deploying');
  assert.equal(stageWithoutRun({ codeChanged: false, mergedAgeMs: 4 * 60_000 }), 'live');
  assert.equal(stageWithoutRun({ codeChanged: true, mergedAgeMs: 1000 }), 'deploying');
});
test('#382 hand merge: pr.merged -> Deploying at once, then the default-branch run event judges it by sha', async () => {
  const w = world({ 1: task({ state: 'prod_queued' }) });
  const merged = normaliseGithub('pull_request', { action: 'closed', repository, pull_request: { number: 9, merged: true, merge_commit_sha: 'mmm1111', head: { ref: 'feat/x' } } }, 'm', NOW)!;
  const r = await recordEvent(merged, w.deps);
  assert.equal(r.result, 'merged');
  assert.equal(w.rows[0]!.ev.type, 'pr.merged');
  assert.deepEqual(w.log, ['markMerged:1', 'reconcileProd:1']);
  const deployEv = normaliseGithub('workflow_run', run({ head_branch: 'main', event: 'push', head_sha: 'mmm1111' }), 'n', NOW)!;
  await recordEvent(deployEv, w.deps);
  assert.deepEqual(w.log.slice(2), ['reconcileProd:1']);
  // a second delivery of the merge on an already merged task does not mark it again
  await recordEvent({ ...merged, key: 'gh:other' }, w.deps);
  assert.equal(w.log.filter((l) => l === 'markMerged:1').length, 1);
});
test('cancelled agent run leaves In progress even if its callback never came', async () => {
  const w = world({ 1: task({ state: 'working', runActive: true }) });
  const ev = normaliseGithub('workflow_run', run({ path: '.github/workflows/openpocket.yml', conclusion: 'cancelled' }), 'c', NOW)!;
  const r = await recordEvent(ev, w.deps);
  assert.equal(r.result, 'run cleared');
  assert.equal(w.deps.actions.task && (await w.deps.actions.task(1))!.runActive, false);
  // a run that ends while the task is not active only refreshes
  const w2 = world({ 1: task() });
  assert.equal((await recordEvent(ev, w2.deps)).result, 'refreshed');
});

test('spike: the task machine only uses known event types and prints a diagram', async () => {
  const { taskMachine, toMermaid } = await import('./taskmachine.js');
  for (const s of Object.values(taskMachine.states)) for (const ev of Object.keys(s.on ?? {})) assert.ok((EVENT_TYPES as string[]).includes(ev));
  assert.match(toMermaid(), /pr_open --> merged: pr.merged/);
});

test('workflow_job on a task branch is a checks.changed event, on the default branch nothing', () => {
  const repository = { full_name: 'acme/shop', default_branch: 'main' };
  const ev = normaliseGithub('workflow_job', { repository, workflow_job: { head_branch: 'feat/x', head_sha: 'abc', status: 'completed', conclusion: 'failure' } }, 'd9', NOW);
  assert.equal(ev?.type, 'checks.changed');
  assert.equal(normaliseGithub('workflow_job', { repository, workflow_job: { head_branch: 'main', head_sha: 'abc' } }, 'd9', NOW), null);
});
