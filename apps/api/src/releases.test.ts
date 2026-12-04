import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Member } from './approvals.js';
import { can } from './permissions.js';
import { getDef, parseSetting, resolveSettings } from './settings.js';
import {
  afterFeatureRevert, canApproveIntoFeature, cannotJoin, cannotLeave, cleanReason, featureCommentEvent, featureCommentsBrief, featureRevertPlan,
  mergeMessage, nextHeldBy, nextStage, notifyCommentTo, previousStage, releaseBranch, stagePath, takeOutPlan, taskIsGone,
  type ApproveIntoInput,
} from './releases.js';

const read = (f: string) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
const person: Member = { userId: 1, agent: false, role: 'contributor', riskLimit: null, kinds: null, legs: null, canOverride: null };
const agent: Member = { userId: null, agent: true, role: 'contributor', riskLimit: 0.3, kinds: null, legs: null, canOverride: null };
const base: ApproveIntoInput = {
  member: person, releaseState: 'open', releaseStage: 'building', taskState: 'waiting', taskRunning: false, checksMode: 'full', checks: 'passed',
  risk: 0.1, kind: 'preview', files: ['src/a.ts'], creatorId: 1, projectRiskLimit: 0.5,
};

test('the staging and QA settings exist with off defaults; there is no features switch (OP #669)', () => {
  const s = resolveSettings({});
  assert.equal('features_enabled' in s, false);
  assert.equal(s.use_staging, false);
  assert.equal(s.require_qa, false);
  assert.equal(s.checks_mode, 'full');
  assert.equal(parseSetting('checks_mode', 'cheap'), 'cheap');
  assert.equal(parseSetting('checks_mode', 'fast'), undefined);
  assert.equal(getDef('features_enabled'), undefined);
  assert.equal(getDef('use_staging')?.group, 'Features');
});

test('branch names are release/<n>-<slug>', () => {
  assert.equal(releaseBranch(3, 'Checkout Flow!'), 'release/3-checkout-flow');
  assert.equal(releaseBranch(4, '???'), 'release/4');
});

test('the reason is optional but always accepted', () => {
  assert.equal(cleanReason(undefined), null);
  assert.equal(cleanReason('   '), null);
  assert.equal(cleanReason(' too risky '), 'too risky');
  assert.throws(() => cleanReason('x'.repeat(1001)), /at most/);
});

test('joining: one project, nothing running, not live, feature open', () => {
  const t = { id: 5, projectId: 1, state: 'ready', prodState: null, runActive: false, followups: 0, releaseId: null };
  const r = { id: 9, projectId: 1, state: 'open' as const, solo: false };
  assert.equal(cannotJoin(t, r), null);
  assert.match(cannotJoin({ ...t, projectId: 2 }, r) ?? '', /one project/);
  assert.match(cannotJoin({ ...t, state: 'merged', prodState: 'live' }, r) ?? '', /already live/);
  assert.match(cannotJoin({ ...t, state: 'working', runActive: true }, r) ?? '', /running or queued/);
  assert.match(cannotJoin(t, { ...r, state: 'going_out' }) ?? '', /going out/);
  assert.match(cannotJoin({ ...t, releaseId: 9 }, r) ?? '', /already in this feature/);
  assert.match(cannotLeave({ runActive: false, followups: 0, state: 'ready' }, 'in_feature') ?? '', /Take it out/);
  assert.equal(cannotLeave({ runActive: false, followups: 0, state: 'ready' }, 'rejected'), null);
});

test('approve into the feature: one function for people and the agent', () => {
  assert.deepEqual(canApproveIntoFeature(base), { ok: true });
  assert.equal(canApproveIntoFeature({ ...base, checks: 'failed' }).ok, false);
  assert.equal(canApproveIntoFeature({ ...base, checks: 'pending' }).ok, false);
  assert.equal(canApproveIntoFeature({ ...base, releaseState: 'going_out' }).ok, false);
  assert.equal(canApproveIntoFeature({ ...base, taskState: 'rejected' }).ok, false);
  assert.equal(canApproveIntoFeature({ ...base, taskRunning: true }).ok, false);
  assert.equal(canApproveIntoFeature({ ...base, member: { ...person, role: 'viewer' } }).ok, false);
  // none: the checks need not have run, a person may approve, the agent never does
  assert.equal(canApproveIntoFeature({ ...base, checksMode: 'none', checks: 'not_run' }).ok, true);
  const v = canApproveIntoFeature({ ...base, member: agent, checksMode: 'none', checks: 'not_run' });
  assert.ok(!v.ok && /never approved by the agent/.test(v.reason));
  // the agent uses the same member limits as people and never approves sensitive files
  assert.equal(canApproveIntoFeature({ ...base, member: agent, risk: 0.2 }).ok, true);
  assert.equal(canApproveIntoFeature({ ...base, member: agent, risk: 0.4 }).ok, false);
  assert.equal(canApproveIntoFeature({ ...base, member: agent, files: ['.github/workflows/deploy.yml'] }).ok, false);
});

test('stage chain follows the two project rules; turning staging off turns QA off', () => {
  assert.deepEqual(stagePath({ useStaging: false, requireQa: true }), ['building', 'live']);
  assert.deepEqual(stagePath({ useStaging: true, requireQa: false }), ['building', 'on_staging', 'live']);
  assert.deepEqual(stagePath({ useStaging: true, requireQa: true }), ['building', 'ready_for_qa', 'qa_approved', 'live']);
  assert.equal(nextStage({ useStaging: false, requireQa: false }, 'building'), 'live');
  assert.equal(nextStage({ useStaging: false, requireQa: false }, 'live'), null);
  assert.equal(previousStage({ useStaging: true, requireQa: true }, 'qa_approved'), 'ready_for_qa');
});

test('Next is held while tasks wait; rejected and taken-out tasks never block it', () => {
  assert.match(nextHeldBy([{ state: 'in_feature' }, { state: 'waiting' }]) ?? '', /1 task still waiting/);
  assert.match(nextHeldBy([{ state: 'waiting' }, { state: 'waiting' }]) ?? '', /2 tasks still waiting/);
  assert.equal(nextHeldBy([{ state: 'in_feature' }, { state: 'rejected' }, { state: 'taken_out' }]), null);
  assert.match(nextHeldBy([{ state: 'rejected' }]) ?? '', /No task is in this feature/);
});

test('merge commits carry the task, the reason when given, and Approved-by', () => {
  const m = mergeMessage({ taskRef: 'OP-12', taskTitle: 'Add button', featureNumber: 3, reason: 'looks right', approvedBy: ['Alex'] });
  assert.equal(m.title, 'Merge OP-12: Add button into feature #3');
  assert.match(m.body, /Reason: looks right/);
  assert.match(m.body, /Approved-by: Alex/);
  assert.equal(mergeMessage({ taskRef: 'OP-1', taskTitle: 't', featureNumber: 1, reason: null, approvedBy: [] }).body, '');
});

test('take out and whole-feature revert plans; a revert reopens the feature with its tasks', () => {
  assert.deepEqual(takeOutPlan({ state: 'in_feature', mergeSha: 'abc' }), { ok: true, mergeSha: 'abc' });
  assert.equal(takeOutPlan({ state: 'waiting', mergeSha: null }).ok, false);
  assert.equal(takeOutPlan({ state: 'in_feature', mergeSha: null }).ok, false);
  assert.equal(featureRevertPlan({ state: 'open', mergeSha: 'x', targetBranch: 'main' }).ok, false);
  assert.deepEqual(featureRevertPlan({ state: 'live', mergeSha: 'x', targetBranch: 'main' }), { ok: true, mergeSha: 'x', branch: 'main' });
  assert.deepEqual(afterFeatureRevert([{ state: 'in_feature' }, { state: 'rejected' }, { state: 'taken_out' }]), ['waiting', 'rejected', 'taken_out']);
});

test('a comment is one event for the existing dispatch; the author is not told; everyone on the project may comment', () => {
  const e = featureCommentEvent({ releaseId: 3, projectId: 1, authorUserId: 7, text: 'Looks   good\nto me' });
  assert.deepEqual(e, { kind: 'feature.comment', releaseId: 3, projectId: 1, authorUserId: 7, text: 'Looks good to me' });
  assert.deepEqual(notifyCommentTo([1, 7, 9], 7), [1, 9]);
  for (const role of ['owner', 'admin', 'project_admin', 'contributor', 'viewer'] as const) assert.ok(can(role, 'feature.comment'), role);
  assert.ok(!can('viewer', 'feature.approve') && !can('viewer', 'feature.manage'));
  assert.equal(featureCommentsBrief([]), '');
  assert.match(featureCommentsBrief([{ body: 'Keep it small', createdAt: '2026-11-27T10:00:00Z' }]), /## Feature comments[\s\S]*Keep it small/);
});

test('guards: merges are merge commits, comments start no run and send no push, the engine does not import the service', () => {
  const gh = read('github.ts');
  const pull = gh.slice(gh.indexOf('export async function mergePull'), gh.indexOf('export async function headSha'));
  assert.match(pull, /merge_method: 'merge'/);
  assert.ok(!/merge_method: 'squash'|squash_merge/.test(read('releaseengine.ts') + read('releases.ts') + read('releasewire.ts')));
  const eng = read('releaseengine.ts');
  const comment = eng.slice(eng.indexOf('export async function commentOnFeature'), eng.indexOf('/** The feature\'s comments, for the brief'));
  assert.ok(comment.includes('raiseComment') && !/notify\(|announce\(|continueTask|dispatch/.test(comment));
  assert.ok(!/from '\.\/service\.js'/.test(eng));
  // every state change of a feature is a table of kinds, not ad-hoc strings
  assert.ok(!/DROP TABLE|DROP COLUMN/i.test(read('schema.sql').split('Features engine (OP #555')[1] ?? 'DROP TABLE'));
});

// OP #707: closed and archived tasks never hold a feature back.
test('a closed or archived task is gone; nothing else is', () => {
  assert.equal(taskIsGone({ state: 'closed' }), true);
  assert.equal(taskIsGone({ state: 'pr_open', archiveOverride: 'archived' }), true);
  assert.equal(taskIsGone({ state: 'pr_open', archiveOverride: 'active' }), false);
  // OP #730: merged tasks stay in their feature as done, archived or not.
  assert.equal(taskIsGone({ state: 'merged', archiveOverride: 'archived' }), false);
  assert.equal(taskIsGone({ state: 'pr_open', archiveOverride: 'archived' }, 'in_feature'), false);
  assert.equal(taskIsGone({ state: 'pr_open' }), false);
});

test('a gone task never counts as waiting and never says take them out', () => {
  assert.equal(nextHeldBy([{ state: 'waiting', gone: true }, { state: 'in_feature' }]), null);
  assert.match(nextHeldBy([{ state: 'waiting', gone: true }]) ?? '', /No task is in this feature yet/);
  assert.match(nextHeldBy([{ state: 'waiting', gone: true }, { state: 'waiting' }]) ?? '', /^1 task still waiting/);
});

test('a closed task can leave a feature at any time; a running open one still cannot', () => {
  assert.equal(cannotLeave({ runActive: true, followups: 1, state: 'closed' }, 'waiting'), null);
  assert.equal(cannotLeave({ runActive: false, followups: 0, state: 'pr_open', archiveOverride: 'archived' }, 'waiting'), null);
  assert.match(cannotLeave({ runActive: true, followups: 0, state: 'working' }, 'waiting') ?? '', /running/);
});
