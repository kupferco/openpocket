import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BLOCKED_ANNOUNCE_MS, BLOCKED_MARK, batchOutcome, featureRunVerdict, goingOutDecision, NO_RUN_MS, NO_SHA_GRACE_MS, NOTHING_TO_DEPLOY_MS, NOTHING_TO_DEPLOY_LINE, lockReleasedLine, releaseLockBlocker, shouldAnnounceBlocked, whyItWaits,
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
  assert.equal(whyItWaits({ ...base, blockedByTask: 576 }), "Waiting for OP-576's deploy to finish");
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
  assert.doesNotMatch(src, /staleOverlap/, 'refresh merges main only for a real conflict (OP #718)');
});

// OP #659
import { lockHolderLine, stalledReleasable, STALLED_GRACE_MS } from './prodlock.js';

test('the waiting line names the batch, its tasks and how long it has held the lock', () => {
  const line = lockHolderLine({ batchId: 7, taskIds: [3, 4], status: 'deploying', since: 0 }, 14 * 60_000 + 5000);
  assert.equal(line, 'Waiting for the prod lock: batch #7 (OP-3, OP-4) is deploying, held for 14 min');
  assert.match(lockHolderLine({ batchId: 7, taskIds: [], status: 'stalled', since: null }, 1), /has not reported$/);
});

test('a blocked batch says who holds the lock, in the event reason', async () => {
  const repo = memoryTrainRepo();
  let t = 1_000_000;
  const events: TrainEvent[] = [];
  const deps: TrainDeps = { now: () => t, checks: async (m) => ({ state: 'pass', sha: m.approvedSha }), merge: async (m) => ({ ok: true, sha: `s${m.taskId}` }), onEvents: (_b, e) => void events.push(...e) };
  const first = await boardTask(repo, { projectId: 1, taskId: 1, prNumber: 101, approvedSha: 'h1', checksPending: false, now: t });
  t += 20_000;
  await tickBatch(repo, deps, (first as { batchId: number }).batchId, 'i');
  const second = await boardTask(repo, { projectId: 1, taskId: 2, prNumber: 102, approvedSha: 'h2', checksPending: false, now: t });
  t += 20_000;
  await tickBatch(repo, deps, (second as { batchId: number }).batchId, 'i');
  const w = events.find((e) => e.type === 'waiting_lock') as Extract<TrainEvent, { type: 'waiting_lock' }>;
  assert.match(w.reason, /batch #\d+ \(OP-1\) is deploying, held for 0 min/);
});

test('a stalled batch is released only with no active run and after the grace period', () => {
  const base = { mergedAt: 0, deadlineMs: 20 * 60_000, now: 20 * 60_000 + STALLED_GRACE_MS, activeRuns: 0 };
  assert.equal(stalledReleasable(base), true);
  assert.equal(stalledReleasable({ ...base, activeRuns: 1 }), false);
  assert.equal(stalledReleasable({ ...base, now: base.now - 1 }), false);
  assert.equal(stalledReleasable({ ...base, mergedAt: null }), false);
});

test('a green run frees the lock from deploying and from stalled, and the next batch can leave', async () => {
  for (const stall of [false, true]) {
    const repo = memoryTrainRepo();
    const t = 1_000_000;
    const deps: TrainDeps = { now: () => t + 60_000, checks: async (m) => ({ state: 'pass', sha: m.approvedSha }), merge: async (m) => ({ ok: true, sha: `s${m.taskId}` }) };
    const f = await boardTask(repo, { projectId: 1, taskId: 1, prNumber: 101, approvedSha: 'h1', checksPending: false, now: t });
    const id = (f as { batchId: number }).batchId;
    await tickBatch(repo, deps, id, 'i');
    if (stall) assert.equal(await repo.transition(id, ['deploying'], 'stalled'), 'ok');
    assert.equal(featureRunVerdict({ status: 'completed', conclusion: 'success' }), 'live');
    assert.ok(await finishDeploy(repo, id, 'live', t));
    const next = await boardTask(repo, { projectId: 1, taskId: 2, prNumber: 102, approvedSha: 'h2', checksPending: false, now: t });
    assert.equal(await repo.transition((next as { batchId: number }).batchId, ['open'], 'departing'), 'ok');
  }
});

test('a going-out feature always frees itself (OP #669 step 1)', () => {
  const now = 10_000_000;
  const base = { deploySha: 'abc', goingOutAt: now - 1000, now, run: null, later: null, activeRuns: 0 };
  // no sha: waits a grace, then is released with a note
  assert.equal(goingOutDecision({ ...base, deploySha: null }).action, 'wait');
  assert.equal(goingOutDecision({ ...base, deploySha: null, goingOutAt: now - NO_SHA_GRACE_MS }).action, 'release');
  // no run: waits, then is released only when nothing is active on GitHub
  assert.equal(goingOutDecision(base).action, 'wait');
  assert.equal(goingOutDecision({ ...base, goingOutAt: now - NO_RUN_MS }).action, 'release');
  assert.equal(goingOutDecision({ ...base, goingOutAt: now - NO_RUN_MS, activeRuns: 1 }).action, 'wait');
  // OP #760: a docs- or script-only merge: GitHub ran other workflows for the commit (gitleaks) but no production deploy
  const skipped = { ...base, goingOutAt: now - NOTHING_TO_DEPLOY_MS, commitRuns: 1 };
  const d = goingOutDecision(skipped);
  assert.deepEqual(d, { action: 'nothing', note: NOTHING_TO_DEPLOY_LINE });
  assert.equal(goingOutDecision({ ...skipped, goingOutAt: now - 1000 }).action, 'wait', 'short bounded wait first');
  assert.equal(goingOutDecision({ ...skipped, activeRuns: 1 }).action, 'wait', 'a deploy still active on GitHub: keep waiting');
  assert.equal(goingOutDecision({ ...skipped, commitRuns: 0 }).action, 'wait', 'GitHub shows nothing for the commit yet');
  assert.equal(goingOutDecision({ ...skipped, commitRuns: null }).action, 'wait', 'unreadable: never guess');
  assert.equal(goingOutDecision({ ...skipped, run: { status: 'in_progress', conclusion: null } }).action, 'wait', 'a deploy run exists: its verdict decides');
  // cancelled by a newer push is not a failure: the later run decides
  const cancelled = { status: 'completed', conclusion: 'cancelled' };
  assert.equal(goingOutDecision({ ...base, run: cancelled, later: { status: 'completed', conclusion: 'success' } }).action, 'live');
  assert.equal(goingOutDecision({ ...base, run: cancelled, later: { status: 'in_progress', conclusion: null } }).action, 'wait');
  assert.equal(goingOutDecision({ ...base, run: cancelled, later: { status: 'completed', conclusion: 'failure' } }).action, 'failed');
  assert.equal(goingOutDecision({ ...base, run: cancelled, activeRuns: 1 }).action, 'wait');
  assert.equal(goingOutDecision({ ...base, run: cancelled }).action, 'failed');
  // ordinary verdicts
  assert.equal(goingOutDecision({ ...base, run: { status: 'completed', conclusion: 'success' } }).action, 'live');
  assert.equal(goingOutDecision({ ...base, run: { status: 'completed', conclusion: 'failure' } }).action, 'failed');
  assert.equal(goingOutDecision({ ...base, run: { status: 'waiting', conclusion: null } }).action, 'wait');
});

// OP #778: a going-live run that GitHub ended cancelled because a job failed is a failure naming that job.
test('a going-live run that failed names the failing job', () => {
  const d = goingOutDecision({ deploySha: 'abc', goingOutAt: 0, now: 1000, run: { status: 'completed', conclusion: 'failure', failedJob: 'unit' }, later: null, activeRuns: 0 });
  assert.equal(d.action, 'failed');
  assert.match((d as { note: string }).note, /unit/);
});
