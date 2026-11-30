import assert from 'node:assert/strict';
import { test } from 'node:test';
import { config } from './config.js';
import { claudeBlock } from './onboard.js';
import { previewLoginEnabled } from './previewlogin.js';
import { testPassword } from './testuser.js';

test('the test login is on for a preview with the secret, off everywhere else', () => {
  assert.equal(previewLoginEnabled('preview', 'pw'), true);
  for (const env of ['production', 'staging', 'viber-staging', '', 'Preview', 'development']) {
    assert.equal(previewLoginEnabled(env, 'pw'), false, env);
  }
  assert.equal(previewLoginEnabled('preview', undefined), false);
  assert.equal(previewLoginEnabled('preview', ''), false);
});

test('this test process is not a preview, so the login is off', () => {
  assert.equal(config.previewTestPassword, null);
});

test('each app gets its own stable password', () => {
  const a = testPassword({ owner: 'o', name: 'a' });
  assert.equal(a, testPassword({ owner: 'o', name: 'a' }));
  assert.notEqual(a, testPassword({ owner: 'o', name: 'b' }));
  assert.ok(a.length >= 32);
});

test('onboarding writes the preview test login rules into CLAUDE.md', () => {
  assert.match(claudeBlock('Owner', 'acme/pocket'), /Preview test login/);
  assert.match(claudeBlock('Owner', 'acme/pocket'), /PREVIEW_TEST_PASSWORD/);
});

import { previewTestPassword } from './previewlogin.js';
test('the derived preview password: per preview, stable, preview only', () => {
  const a = previewTestPassword('preview', undefined, 'key', '1');
  assert.match(a!, /^[0-9a-f]{32}$/);
  assert.equal(a, previewTestPassword('preview', undefined, 'key', '1'));
  assert.notEqual(a, previewTestPassword('preview', undefined, 'key', '2'));
  assert.equal(previewTestPassword('preview', 'given', 'key', '1'), 'given');
  for (const env of ['production', 'staging', 'viber-staging', '']) {
    assert.equal(previewTestPassword(env, undefined, 'key', '1'), undefined, env);
    assert.equal(previewTestPassword(env, 'given', 'key', '1'), undefined, env);
  }
});
