import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  resolveApprovers, mayApprove, checkMemberLimit, mayOverrideRules, checkOverride, checkZeroHuman, zeroHumanMayBypass, neverBypass,
  handOverTo, complete, waitingOn, approvedByTrailers, approvalComment, weeklySummary, summaryDue, agentMemberDefaults, eligibleCount, type Member, type DecisionInput,
} from './approvals.js';
import { resolve } from './settingslayers.js';

const owner: Member = { userId: 1, agent: false, role: 'owner', riskLimit: null, kinds: null, legs: null, canOverride: null };
const dev: Member = { userId: 2, agent: false, role: 'contributor', riskLimit: 0.3, kinds: null, legs: null, canOverride: null };
const viewer: Member = { userId: 3, agent: false, role: 'viewer', riskLimit: null, kinds: null, legs: null, canOverride: null };
const agent: Member = { userId: null, agent: true, role: 'contributor', riskLimit: 0.35, kinds: null, legs: null, canOverride: false };

test('a new org has one leg and the owner approves; nobody named falls back to the owner', () => {
  const a = resolveApprovers([], [owner], 1, 1);
  assert.deepEqual(a, [{ leg: 1, label: 'Tech', userId: 1, agent: false, fallback: true }]);
  const b = resolveApprovers([{ leg: 2, label: 'Design', role: 'contributor' }], [owner, dev], 2, 1);
  assert.equal(b[1]!.userId, 2);
  assert.equal(b[0]!.fallback, true);
});

test('viewers are never named, and a leg limit on the member keeps them off other legs', () => {
  const p = [{ leg: 1, label: 'Tech', userId: 3 }];
  assert.equal(resolveApprovers(p, [owner, viewer], 1, 1)[0]!.fallback, true);
  const onlyLeg2 = { ...dev, legs: [2] };
  assert.equal(resolveApprovers([{ leg: 1, label: 'Tech', userId: 2 }], [owner, onlyLeg2], 1, 1)[0]!.fallback, true);
});

const base = (m: Member, over: Partial<DecisionInput> = {}): DecisionInput => ({
  member: m, leg: 1, approvers: resolveApprovers([{ leg: 1, label: 'Tech', userId: m.userId }], [m, owner], 1, 1), risk: 0.2, kind: 'preview',
  files: ['src/a.ts'], creatorId: 9, rules: { fourEyes: false, noSelf: false, eligibleApprovers: 1 }, projectRiskLimit: 0.35, ...over,
});

test('self-approval is allowed by default; no-self and four-eyes (2+ approvers) turn it off', () => {
  assert.equal(mayApprove(base(owner, { creatorId: 1 })).ok, true);
  assert.equal(mayApprove(base(owner, { creatorId: 1, rules: { fourEyes: false, noSelf: true, eligibleApprovers: 1 } })).ok, false);
  assert.equal(mayApprove(base(owner, { creatorId: 1, rules: { fourEyes: true, noSelf: false, eligibleApprovers: 1 } })).ok, true);
  assert.equal(mayApprove(base(owner, { creatorId: 1, rules: { fourEyes: true, noSelf: false, eligibleApprovers: 2 } })).ok, false);
});

test('a member limit caps risk; above it the answer says hand over', () => {
  assert.equal(mayApprove(base(dev)).ok, true);
  const r = mayApprove(base(dev, { risk: 0.5 }));
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.handOver, true);
  assert.equal(mayApprove(base(dev, { kind: 'database', member: { ...dev, kinds: ['preview'] } })).ok, false);
});

test('viewers and unnamed members cannot approve', () => {
  assert.equal(mayApprove(base(viewer)).ok, false);
  assert.equal(mayApprove(base(dev, { approvers: resolveApprovers([], [owner], 1, 1) })).ok, false);
});

test('the agent: within limit yes; above limit or never-bypass files, hand over', () => {
  const ap = (o: Partial<DecisionInput> = {}) => base(agent, { approvers: [{ leg: 1, label: 'Tech', userId: null, agent: true, fallback: false }], ...o });
  assert.equal(mayApprove(ap()).ok, true);
  assert.equal(mayApprove(ap({ risk: 0.4 })).ok, false);
  const s = mayApprove(ap({ files: ['apps/api/src/schema.sql'] }));
  assert.equal(s.ok, false);
  assert.match(!s.ok ? s.reason : '', /database schema/);
  assert.equal(mayApprove(ap({ zeroHuman: true, files: ['.github/workflows/deploy.yml'] })).ok, false);
  assert.equal(mayApprove(ap({ risk: 0.3, projectRiskLimit: 0.2, member: { ...agent, riskLimit: null } })).ok, false);
});

test('agent guardrails: limit never above the project limit, never owner or admin, only owners/admins set limits', () => {
  assert.match(checkMemberLimit({ actorRole: 'owner', riskLimit: 0.9, projectRiskLimit: 0.35, agent: true })!, /project's risk limit/);
  assert.equal(checkMemberLimit({ actorRole: 'owner', riskLimit: 0.3, projectRiskLimit: 0.35, agent: true }), null);
  assert.match(checkMemberLimit({ actorRole: 'owner', riskLimit: null, projectRiskLimit: 0.35, agent: true })!, /needs a limit/);
  assert.match(checkMemberLimit({ actorRole: 'owner', riskLimit: 0.2, projectRiskLimit: 0.35, agent: true, targetRole: 'admin' })!, /never be an owner/);
  assert.match(checkMemberLimit({ actorRole: 'project_admin', riskLimit: 0.2, projectRiskLimit: 1, agent: false })!, /owners and admins/);
  assert.equal(agentMemberDefaults(0.35).role, 'contributor');
});

test('override permission: project admin and above by default, never the agent, loosening needs a reason, locks win', () => {
  assert.equal(mayOverrideRules({ role: 'project_admin', canOverride: null, agent: false }), true);
  assert.equal(mayOverrideRules({ role: 'contributor', canOverride: null, agent: false }), false);
  assert.equal(mayOverrideRules({ role: 'contributor', canOverride: true, agent: false }), true);
  assert.equal(mayOverrideRules({ role: 'owner', canOverride: true, agent: true }), false);
  assert.equal(checkOverride({ member: dev, author: true, loosens: false, reason: '', blockedByLock: false }), null);
  assert.match(checkOverride({ member: dev, author: true, loosens: true, reason: 'x', blockedByLock: false })!, /permission/);
  assert.match(checkOverride({ member: owner, author: false, loosens: true, reason: ' ', blockedByLock: false })!, /reason/);
  assert.equal(checkOverride({ member: owner, author: false, loosens: true, reason: 'urgent', blockedByLock: false }), null);
  assert.match(checkOverride({ member: owner, author: true, loosens: false, reason: '', blockedByLock: true })!, /locked/);
});

test('org lock: four-eyes locked at the org cannot be switched off by project or task, but can be tightened', () => {
  const org = { approval_four_eyes: { value: true, locked: true } };
  assert.equal(resolve('approval_four_eyes', { org, project: { approval_four_eyes: { value: false } }, task: { approval_four_eyes: { value: false } } }).value, true);
  assert.equal(resolve('approval_prod_legs', { org: { approval_prod_legs: { value: 2, locked: true } }, project: { approval_prod_legs: { value: 1 } } }).value, 2);
  assert.equal(resolve('approval_prod_legs', { org: { approval_prod_legs: { value: 2, locked: true } }, project: { approval_prod_legs: { value: 3 } } }).value, 3);
  assert.equal(resolve('approval_four_eyes', {}).value, false);
});

test('staging and prod are separate: default staging one leg, prod as configured', () => {
  assert.equal(resolve('approval_staging_legs', {}).value, 1);
  const prod = resolveApprovers([], [owner], 3, 1);
  assert.equal(prod.length, 3);
  assert.deepEqual(resolveApprovers([], [owner], 1, 1).length, 1);
});

test('hand over goes to the named human, else the owner; complete and waiting read plainly', () => {
  const ap = resolveApprovers([{ leg: 1, label: 'Tech', userId: 2 }, { leg: 2, label: 'Business', userId: 2 }], [owner, dev], 2, 1);
  assert.deepEqual(handOverTo(ap, 1, 1), { userId: 2, fallback: false });
  assert.deepEqual(handOverTo([], 1, 1), { userId: 1, fallback: true });
  assert.equal(complete(ap, [{ leg: 1 }]), false);
  assert.equal(complete(ap, [{ leg: 1 }, { leg: 2 }]), true);
  assert.match(waitingOn(ap, [{ leg: 1 }]), /business approval.*no timeout/);
  assert.equal(eligibleCount(ap), 1);
});

test('zero human approvals: owner only, and the never-bypass list always needs a human', () => {
  assert.equal(checkZeroHuman('owner'), null);
  assert.ok(checkZeroHuman('admin'));
  assert.equal(zeroHumanMayBypass(['README.md']).ok, true);
  assert.equal(zeroHumanMayBypass(['src/auth/login.ts']).ok, false);
  assert.deepEqual(neverBypass(['a.ts']), []);
  const text = weeklySummary('Acme', [{ decision: 'approved', actorAgent: true, reason: '', risk: 0.1, taskRef: 'ACM-1' }, { decision: 'handed_over', actorAgent: true, reason: 'above limit', risk: 0.6, taskRef: 'ACM-2' }]);
  assert.match(text, /approved 1 changes, handed over 1/);
  assert.equal(summaryDue(null, new Date()), true);
  assert.equal(summaryDue(new Date(Date.now() - 3 * 86_400_000), new Date()), false);
});

test('GitHub trail: Approved-by trailers and a PR comment, no line breaks smuggled in', () => {
  assert.equal(approvedByTrailers(['Sam', 'Sam', 'Ana\nSigned-off-by: x']), 'Approved-by: Sam\nApproved-by: Ana Signed-off-by: x');
  assert.equal(approvedByTrailers([]), '');
  assert.match(approvalComment('prod', ['Sam'], true), /Approved by Sam.*agent.*put live/);
});

test('schema: additive tables, no tenant word, no destructive statements', () => {
  const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').split('Approvals core (OP #439')[1]!;
  for (const t of ['approval_policies', 'member_approval_settings', 'task_approvals', 'approval_decisions']) assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}`));
  assert.doesNotMatch(sql, /tenant/i);
  assert.doesNotMatch(sql, /DROP TABLE|DROP COLUMN/i);
});
