import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { approvalChangeNote, prodEnvironmentFor, OPEN_ENV, PROTECTED_ENV, PROD_ENV_VARIABLE } from './prodenv.js';

test('A uses an environment without reviewers, B the protected one', () => {
  assert.equal(prodEnvironmentFor('voice_confirm'), OPEN_ENV);
  assert.equal(prodEnvironmentFor('github_approval'), PROTECTED_ENV);
  assert.notEqual(OPEN_ENV, PROTECTED_ENV);
});

test('a change is recorded in plain words, no change says nothing', () => {
  assert.equal(approvalChangeNote('github_approval', 'github_approval', 'web'), null);
  assert.match(approvalChangeNote('github_approval', 'voice_confirm', 'web')!, /OpenPocket approval is enough.*no longer wait/);
  assert.match(approvalChangeNote('voice_confirm', 'github_approval', 'mcp')!, /Also require approval on GitHub/);
});

test('the workflows read the variable and fall back to the protected environment', () => {
  for (const f of ['../../../templates/deploy-cloudrun.yml', '../../../.github/workflows/deploy.yml']) {
    const text = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(text.includes(`vars.${PROD_ENV_VARIABLE} || 'production'`), f);
  }
});
