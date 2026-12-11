import test from 'node:test';
import assert from 'node:assert/strict';
import { signedOutStep, SIGNED_OUT_PATH } from '../../api/src/signedout.ts';

test('OP #792: login=1 opens sign-in, no parameter opens sign-up', () => {
  assert.equal(signedOutStep('?login=1'), 'signin');
  assert.equal(signedOutStep('?foo=2&login=1'), 'signin');
  assert.equal(signedOutStep(''), 'signup');
  assert.equal(signedOutStep('?foo=1'), 'signup');
  assert.equal(signedOutStep('?login=0'), 'signup');
});

test('OP #792: sign-in goes straight to the GitHub sign-in route, sign-up to /signup', () => {
  assert.equal(SIGNED_OUT_PATH.signin, '/account/signin?next=/');
  assert.equal(SIGNED_OUT_PATH.signup, '/signup');
});
