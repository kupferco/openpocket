import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkVariables, checkOldRepoSilenced, checkEnvironments, checkSecrets, checkWifBinding, checkWebhook, summarize } from './cutover-check.mjs';

const full = { GCP_WIF_PROVIDER: 'p', GCP_DEPLOY_SA: 's', GCP_PROJECT: 'x', GCP_REGION: 'r', SERVICE_PREFIX: 'viber' };

test('variables: all present passes, missing fails, mismatch with old fails', () => {
  assert.ok(checkVariables(full).every((r) => r.status === 'ok'));
  assert.equal(checkVariables({ ...full, GCP_REGION: '' }).filter((r) => r.status === 'fail').length, 1);
  assert.equal(checkVariables(full, { ...full, SERVICE_PREFIX: 'other' }).filter((r) => r.status === 'fail').length, 1);
});

test('old repo must have no GCP_ variables left', () => {
  assert.equal(checkOldRepoSilenced({ GCP_PROJECT: '' })[0].status, 'ok');
  assert.equal(checkOldRepoSilenced({ GCP_PROJECT: 'x' })[0].status, 'fail');
});

test('environments: production needs a reviewer', () => {
  const envs = [{ name: 'production', reviewers: 0 }, { name: 'staging', reviewers: 0 }];
  const r = checkEnvironments(envs);
  assert.equal(r.find((x) => x.name === 'environment production').status, 'fail');
  assert.equal(r.find((x) => x.name === 'environment viber-staging').status, 'fail');
  assert.equal(r.find((x) => x.name === 'environment staging').status, 'ok');
});

test('secrets, binding and webhook', () => {
  assert.equal(checkSecrets(['OPENPOCKET_URL']).filter((r) => r.status === 'fail').length, 3);
  const policy = { bindings: [{ role: 'roles/iam.workloadIdentityUser', members: ['principalSet://x/attribute.repository/o/new'] }] };
  assert.equal(checkWifBinding(policy, 'o/new').status, 'ok');
  assert.equal(checkWifBinding(policy, 'o/other').status, 'fail');
  const hook = { active: true, events: ['check_suite', 'deployment_status', 'pull_request', 'workflow_run'], config: { url: 'https://svc/hooks/github' } };
  assert.ok(checkWebhook([hook], 'https://svc').every((r) => r.status === 'ok'));
  assert.equal(checkWebhook([], 'https://svc')[0].status, 'fail');
  assert.equal(checkWebhook([{ ...hook, events: ['pull_request'] }], 'https://svc')[1].status, 'fail');
});

test('summarize counts failures only', () => {
  assert.equal(summarize([{ name: 'a', status: 'manual', detail: '' }, { name: 'b', status: 'fail', detail: 'x' }]).failed, 1);
});
