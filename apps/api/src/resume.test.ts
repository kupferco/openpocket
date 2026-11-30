import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isConflictSkip, resumeVerdict, type ResumeDeploy } from './resume.js';

const held: ResumeDeploy = { env: 'prod', force: false, files: ['a.ts', 'b.ts'], at: '2026-11-11T10:00:00Z' };
const ok = { runActive: false, conflicts: false, checks: 'passed' as const, files: ['b.ts', 'a.ts'] };

test('a conflict fix that changed nothing else with passing checks goes ahead', () => {
  assert.equal(resumeVerdict(held, ok).action, 'go');
});

test('waits while the fix runs, conflicts remain or checks are not in yet', () => {
  assert.equal(resumeVerdict(held, { ...ok, runActive: true }).action, 'wait');
  assert.equal(resumeVerdict(held, { ...ok, conflicts: true }).action, 'wait');
  assert.equal(resumeVerdict(held, { ...ok, checks: 'running' }).action, 'wait');
  assert.equal(resumeVerdict(held, { ...ok, checks: null }).action, 'wait');
});

test('asks again when checks fail or the fix touched other files', () => {
  assert.equal(resumeVerdict(held, { ...ok, checks: 'failed' }).action, 'ask');
  assert.equal(resumeVerdict(held, { ...ok, files: ['a.ts', 'b.ts', 'c.ts'] }).action, 'ask');
  assert.equal(resumeVerdict(held, { ...ok, files: null }).action, 'ask');
});

test('only conflicts hold a deploy for automatic resume', () => {
  assert.ok(isConflictSkip('Has merge conflicts with main'));
  assert.ok(isConflictSkip('Conflicted with #3 in the same batch'));
  assert.ok(!isConflictSkip('Checks failed after updating with main: unit'));
});

import { retryPlan, MAX_AUTO_RETRIES } from './resume.js';

test('a refused merge for an out-of-date branch counts as a conflict', () => {
  assert.ok(isConflictSkip('GitHub refused the merge: Head branch is out of date'));
  assert.ok(isConflictSkip('GitHub refused the merge: Pull Request is not mergeable'));
  assert.ok(!isConflictSkip('GitHub refused the merge: Required status check is expected'));
});

test('automatic conflict retry: sends back twice, then gives up', () => {
  assert.deepEqual(retryPlan(held), { action: 'retry', attempt: 1 });
  assert.deepEqual(retryPlan({ ...held, retries: 1 }), { action: 'retry', attempt: 2 });
  const last = retryPlan({ ...held, retries: MAX_AUTO_RETRIES });
  assert.equal(last.action, 'give_up');
  assert.equal(MAX_AUTO_RETRIES, 2);
});

test('after a retry: success deploys, failing checks and extra files do not', () => {
  const r = { ...held, retries: 1 };
  assert.equal(resumeVerdict(r, ok).action, 'go');
  assert.equal(resumeVerdict(r, { ...ok, checks: 'failed' }).action, 'ask');
  assert.equal(resumeVerdict(r, { ...ok, files: ['a.ts', 'b.ts', 'new.ts'] }).action, 'ask');
});

import { conflictPlan } from './resume.js';
import { neverAutoReason } from './neverauto.js';

test('conflict plan: every path sends back first and keeps the approval', () => {
  assert.deepEqual(conflictPlan(held), { action: 'send_back', attempt: 1 });
  assert.deepEqual(conflictPlan({ ...held, retries: 1 }, ['src/a.ts']), { action: 'send_back', attempt: 2 });
});

test('conflict plan: schema, auth, secrets and deploy config go to the owner with a reason', () => {
  for (const f of ['apps/api/src/schema.sql', 'src/auth.ts', '.env.local', 'Dockerfile']) {
    const p = conflictPlan(held, [f]);
    assert.equal(p.action, 'needs_you');
    assert.match((p as { why: string }).why, /never merged automatically/);
  }
  assert.equal(neverAutoReason('src/a.ts'), null);
});

test('conflict plan: the retry limit is respected', () => {
  const p = conflictPlan({ ...held, retries: MAX_AUTO_RETRIES });
  assert.equal(p.action, 'needs_you');
  assert.match((p as { why: string }).why, /still can't be merged/);
});
