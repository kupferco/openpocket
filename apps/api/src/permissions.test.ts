import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIONS, PERMISSIONS, ROLES, can, canApprove, effectiveRole, mayChangeRole } from './permissions.js';
import { singleModeOrgError } from './orgs.js';

test('six roles (qa included), no approver role, no word workspace', () => {
  assert.deepEqual([...ROLES], ['owner', 'admin', 'project_admin', 'contributor', 'qa', 'viewer']);
  assert.ok(!ROLES.some((r) => /approver|workspace/.test(r)));
  assert.ok(!ACTIONS.some((a) => /workspace|tenant/.test(a)));
});

test('every action has at least one role, and owners can do everything', () => {
  for (const a of ACTIONS) {
    assert.ok(PERMISSIONS[a].length > 0, a);
    assert.ok(can('owner', a), `owner can ${a}`);
  }
});

test('role matrix, generated from the table', () => {
  for (const role of ROLES) {
    for (const a of ACTIONS) assert.equal(can(role, a), (PERMISSIONS[a] as readonly string[]).includes(role), `${role} ${a}`);
  }
});

test('viewers look and comment only; contributors start, steer and answer plans', () => {
  for (const a of ACTIONS) assert.equal(can('viewer', a), a === 'see' || a === 'comment' || a === 'feature.comment', `viewer ${a}`);
  for (const a of ['see', 'comment', 'start_task', 'steer_task', 'answer_plan', 'be_named_approver'] as const) assert.ok(can('contributor', a), a);
  assert.ok(!can('contributor', 'change_project_settings'));
  assert.ok(!can('contributor', 'add_remove_projects'));
});

test('qa looks, comments, approves or sends back on staging, and does nothing else', () => {
  for (const a of ACTIONS) {
    assert.equal(can('qa', a), ['see', 'comment', 'feature.comment', 'be_named_approver', 'feature.qa_approve'].includes(a), `qa ${a}`);
  }
  assert.ok(!can('contributor', 'feature.qa_approve') && !can('viewer', 'feature.qa_approve'));
  assert.equal(canApprove('qa', true), true);
  assert.equal(effectiveRole(null, 'qa'), 'qa');
  assert.equal(effectiveRole('admin', 'qa'), 'admin');
});

test('org admins manage people and settings but not billing, org deletion or owners', () => {
  assert.ok(can('admin', 'invite_members') && can('admin', 'manage_org_settings') && can('admin', 'lock_org_rules') && can('admin', 'set_member_limits'));
  for (const a of ['manage_billing', 'delete_org', 'remove_owner', 'turn_off_enhanced_security', 'allow_zero_human_approval'] as const) assert.ok(!can('admin', a), a);
  assert.ok(can('project_admin', 'change_project_settings') && !can('project_admin', 'invite_members'));
});

test('approving needs a rule naming the member, and never a viewer', () => {
  assert.equal(canApprove('contributor', true), true);
  assert.equal(canApprove('contributor', false), false);
  assert.equal(canApprove('viewer', true), false);
});

test('the strongest role wins; the last owner stays', () => {
  assert.equal(effectiveRole('admin', 'viewer'), 'admin');
  assert.equal(effectiveRole(null, 'contributor'), 'contributor');
  assert.equal(effectiveRole(null, null), null);
  assert.match(mayChangeRole('owner', 'owner', 'admin', 1) ?? '', /at least one owner/);
  assert.equal(mayChangeRole('owner', 'owner', 'admin', 2), null);
  assert.match(mayChangeRole('admin', 'owner', 'admin', 2) ?? '', /Only an owner/);
  assert.match(mayChangeRole('admin', 'admin', 'owner', 2) ?? '', /Only an owner/);
});

test('single tenant mode allows one org and refuses two', () => {
  assert.equal(singleModeOrgError(1, 'single'), null);
  assert.equal(singleModeOrgError(0, 'single'), null);
  assert.match(singleModeOrgError(2, 'single') ?? '', /one organisation/);
  assert.equal(singleModeOrgError(5, 'multi'), null);
});
