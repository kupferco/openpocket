import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptRefusal, cleanEmail, cleanInviteRole, hashInviteToken, inviteEmail, inviteExpiry, inviteState, newInviteToken } from './invites.js';
import { checkSetup, pickerCandidates, stepsSentence } from './approvalsetup.js';

test('tokens are random and only the hash is kept', () => {
  const a = newInviteToken();
  assert.notEqual(a.token, newInviteToken().token);
  assert.equal(a.hash, hashInviteToken(a.token));
  assert.notEqual(a.hash, a.token);
});

test('emails and roles are cleaned; there is no guest or owner invite role', () => {
  assert.equal(cleanEmail('  Ann@Example.COM '), 'ann@example.com');
  assert.equal(cleanEmail('nope'), null);
  assert.equal(cleanInviteRole('viewer'), 'viewer');
  assert.equal(cleanInviteRole('owner'), null);
});

test('invite state: pending, expired, revoked, accepted; only pending can be taken', () => {
  const now = new Date('2026-01-10T00:00:00Z');
  const exp = inviteExpiry(now);
  assert.equal(inviteState({ acceptedAt: null, revokedAt: null, expiresAt: exp }, now), 'pending');
  assert.equal(inviteState({ acceptedAt: null, revokedAt: null, expiresAt: exp }, new Date(exp.getTime() + 1)), 'expired');
  assert.equal(inviteState({ acceptedAt: null, revokedAt: now, expiresAt: exp }, now), 'revoked');
  assert.equal(inviteState({ acceptedAt: now, revokedAt: null, expiresAt: exp }, now), 'accepted');
  assert.equal(acceptRefusal('pending'), null);
  assert.ok(acceptRefusal('expired'));
});

test('the email says who, what and the link', () => {
  const m = inviteEmail({ inviter: 'Ann', org: 'Acme', project: 'Web', role: 'contributor', link: 'https://x/invite/t' });
  assert.match(m.subject, /Ann invited you to Web/);
  assert.match(m.text, /https:\/\/x\/invite\/t/);
});

test('the picker offers project members and org owners, never viewers', () => {
  const c = pickerCandidates([
    { userId: 1, name: 'Owner', login: 'o', orgRole: 'owner', projectRole: null },
    { userId: 2, name: 'Dev', login: 'd', orgRole: 'guest', projectRole: 'contributor' },
    { userId: 3, name: 'Watcher', login: 'w', orgRole: 'guest', projectRole: 'viewer' },
  ]);
  assert.deepEqual(c.map((x) => x.userId), [2, 1]);
});

test('setup: 1 to 3 steps, only picker people; Tech only is one approval, Tech and Design two', () => {
  const ok = checkSetup([{ label: 'Tech', userIds: [1] }, { label: 'Design', userIds: [] }], new Set([1, 2]));
  assert.ok(ok.ok);
  if (ok.ok) assert.match(stepsSentence(ok.legs), /2 approvals needed: Tech and Design/);
  assert.equal(checkSetup([], new Set()).ok, false);
  assert.equal(checkSetup([{ label: 'Tech', userIds: [9] }], new Set([1])).ok, false);
  assert.equal(checkSetup(Array(4).fill({ label: 'x', userIds: [] }), new Set()).ok, false);
  assert.match(stepsSentence([{ leg: 1, label: 'Tech', userIds: [] }]), /^One approval needed: Tech/);
});
