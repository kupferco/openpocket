import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BLOCKED_ANNOUNCE_MS, BLOCKED_MARK, batchOutcome, featureRunVerdict, lockReleasedLine, releaseLockBlocker, shouldAnnounceBlocked, whyItWaits,
} from './prodlock.js';
import { boardTask, memoryTrainRepo, tickBatch, finishDeploy, type TrainDeps, type TrainEvent } from './prodtrain.js';
import { can, ROLES } from './permissions.js';
import { approvedForProd } from './service.js';

test('a batch is released once every merged task has a verdict, also when they were already live', () => {
  assert.equal(batchOutcome([{ state: 'merged', prodState: 'live' }, { state: 'merged', prodState: 'live' }]), 'live');
  assert.equal(batchOutcome([{ state: 'merged', prodState: 'deploying' }]), null);
  assert.equal(batchOutcome([{ state: 'merged', prodState: 'live' }, { state: 'merged', prodState: 'checking' }]), null);
  assert.equal(batchOutcome([{ state: 'merged', prodState: 'failed' }]), 'failed');
  assert.equal(batchOutcome([{ state: 'closed', prodState: null }]), 'live');
  assert.equal(batchOutcome([]), 'live');
});

test('a going-out feature is released from its declared run', () => {
  assert.equal(featureRunVerdict(null), 'wait');
  assert.equal(featureRunVerdict({ status: 'in_progress', conclusion: null }), 'wait');
  assert.equal(featureRunVerdict({ status: 'completed', conclusion: 'success' }), 'live');
  assert.equal(featureRunVerdict({ status: 'completed', conclusion: 'skipped' }), 'live');
  assert.equal(featureRunVerdict({ status: 'completed', conclusion: 'failure' }), 'failed');
  assert.equal(featureRunVerdict({ status: 'completed', conclusion: 'cancelled' }), 'failed');
});

test('the wait line names what it waits for and never says 0 s', () => {
  const base = { batchStatus: 'open', windowClosesAt: 1000, now: 5000, waitingForChecks: false, blockedByTask: null, blockedByFeature: null };
  assert.equal(whyItWaits({ ...base, blockedByTask: 576 }), "Waiting for #576's deploy to finish");
  assert.equal(whyItWaits({ ...base, blockedByFeature: 3 }), 'Waiting for feature #3 to finish going out');
  assert.equal(whyItWaits({ ...base, waitingForChecks: true }), 'Waiting for its checks to pass');
  assert.equal(whyItWaits(base), 'Starting the deploy');
  assert.equal(whyItWaits({ ...base, windowClosesAt: 9000 }), 'Waiting a few seconds for other approved tasks to join');
  for (const f of [base, { ...base, blockedByTask: 1 }, { ...base, waitingForChecks: true }]) assert.ok(!/\b0 s\b/.test(whyItWaits(f)));
});

test('the blocked wait is announced once, after five minutes', () => {
  assert.equal(shouldAnnounceBlocked({ now: 4 * 60_000, windowClosesAt: 0, note: null }), false);
  assert.equal(shouldAnnounceBlocked({ now: BLOCKED_ANNOUNCE_MS, windowClosesAt: 0, note: null }), true);
  assert.equal(shouldAnnounceBlocked({ now: BLOCKED_ANNOUNCE_MS * 2, windowClosesAt: 0, note: BLOCKED_MARK }), false);
});

test('a train held behind another deploy announces once and leaves when the lock frees', async () => {
  const repo = memoryTrainRepo();
  let t = 1_000_000;
  const events: TrainEvent[] = [];
  const deps: TrainDeps = { now: () => t, checks: async (m) => ({ state: 'pass', sha: m.approvedSha }), merge: async (m) => ({ ok: true, sha: `s${m.taskId}` }), onEvents: (_b, e) => void events.push(...e) };
  const first = await boardTask(repo, { projectId: 1, taskId: 1, prNumber: 101, approvedSha: 'h1', checksPending: false, now: t });
  assert.ok(first.ok);
  t += 20_000;
  await tickBatch(repo, deps, (first as { batchId: number }).batchId, 'i'); // departs, merges, deploying
  const second = await boardTask(repo, { projectId: 1, taskId: 2, prNumber: 102, approvedSha: 'h2', checksPending: false, now: t });
  assert.ok(second.ok);
  const id2 = (second as { batchId: number }).batchId;
  t += 20_000;
  assert.equal((await tickBatch(repo, deps, id2, 'i')).kind, 'wait');
  assert.equal(events.filter((e) => e.type === 'blocked').length, 0);
  t += BLOCKED_ANNOUNCE_MS;
  await tickBatch(repo, deps, id2, 'i');
  await tickBatch(repo, deps, id2, 'i');
  assert.equal(events.filter((e) => e.type === 'blocked').length, 1);
  // The lock frees (from GitHub's result): the held batch goes.
  assert.ok(await finishDeploy(repo, (first as { batchId: number }).batchId, 'live', t));
  await tickBatch(repo, deps, id2, 'i');
  assert.equal((await repo.getBatch(id2))?.status, 'deploying');
});

test('releasing the lock by hand refuses while a run is active and when nothing holds it', () => {
  assert.match(releaseLockBlocker({ held: false, activeRuns: 0 }) ?? '', /Nothing holds/);
  assert.match(releaseLockBlocker({ held: true, activeRuns: 1 }) ?? '', /still running/);
  assert.equal(releaseLockBlocker({ held: true, activeRuns: 0 }), null);
  assert.match(lockReleasedLine('Sam'), /^Sam released the prod lock by hand/);
});

test('whoever can approve may release the lock, viewers and QA may not', () => {
  for (const role of ROLES) assert.equal(can(role, 'release_prod_lock'), role !== 'viewer' && role !== 'qa', role);
});

test('an approved or queued task is never brought up to date from main on a hunch', () => {
  assert.equal(approvedForProd({ state: 'prod_queued', prodApprovedSha: null }), true);
  assert.equal(approvedForProd({ state: 'preview_ready', prodApprovedSha: 'abc' }), true);
  assert.equal(approvedForProd({ state: 'preview_ready', prodApprovedSha: null }), false);
});

test('the release always happens in setProdState and refresh follows the approval', () => {
  const src = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
  const early = src.slice(src.indexOf('export async function setProdState'), src.indexOf('await updateTask(task.id, {\n    prodState: next,'));
  assert.match(early, /durableDeployFinished\(project, task\.id, next\)/, 'the early return must still release the lock');
  assert.match(src, /followApproval\(task, headBefore\)/, 'refresh moves the approval when OpenPocket merges main');
  assert.match(src, /!approvedForProd\(task\)/, 'refresh does not sync approved tasks on file overlap');
});
