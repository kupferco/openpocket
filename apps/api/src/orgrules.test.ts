import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanProjectCode, parseRef, policyRefusal, removalRefusal, roleChangeRefusal, isUserRole } from './orgrules.js';

test('four eyes cannot be turned on in a one-person org', () => {
  assert.match(policyRefusal('approval_four_eyes', 'on', 1) ?? '', /at least two/);
  assert.equal(policyRefusal('approval_four_eyes', 'on', 2), null);
  assert.equal(policyRefusal('approval_four_eyes', 'off', 1), null);
  assert.equal(policyRefusal('allow_guests', 'on', 1), null);
});

test('the last owner cannot be demoted or removed; admins cannot touch owners', () => {
  assert.match(roleChangeRefusal('owner', 'owner', 'admin', 1) ?? '', /at least one owner/);
  assert.equal(roleChangeRefusal('owner', 'owner', 'admin', 2), null);
  assert.match(roleChangeRefusal('admin', 'contributor', 'owner', 1) ?? '', /Only an owner/);
  assert.match(removalRefusal('owner', 'owner', 1) ?? '', /at least one owner/);
  assert.match(removalRefusal('admin', 'owner', 2) ?? '', /Only an owner/);
  assert.equal(removalRefusal('admin', 'contributor', 1), null);
});

test('there is no approver role', () => {
  assert.equal(isUserRole('approver'), false);
  assert.equal(isUserRole('contributor'), true);
});

test('project codes and refs', () => {
  assert.equal(cleanProjectCode(' bfa '), 'BFA');
  assert.throws(() => cleanProjectCode('1ab'));
  assert.throws(() => cleanProjectCode('A'));
  assert.deepEqual(parseRef('bfa-12'), { code: 'BFA', number: 12 });
  assert.equal(parseRef('nope'), null);
});
