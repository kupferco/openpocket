import test from 'node:test';
import assert from 'node:assert/strict';
import { detectContract, contractIssues, EMPTY_CONTRACT, UNIVERSAL_EVENTS } from './contract.js';
import { hookSecret, hookUrl, planWebhook, hookState } from './webhooksetup.js';

const pond = `name: Control UI hosting
on:
  push:
    branches: [main]
jobs:
  build:
    runs-on: ubuntu-latest
    steps: [{ run: echo }]
  deploy-hosting:
    needs: build
    runs-on: ubuntu-latest
    steps: [{ run: echo }]
`;
const ci = `name: Tests
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps: [{ run: echo }]
`;
const own = `name: Deploy
on:
  push:
    branches: [main, staging]
jobs:
  check: { runs-on: x, steps: [] }
  deploy: { runs-on: x, steps: [] }
  sync-staging: { runs-on: x, steps: [] }
`;

test('static-site app: control-ui.yml is the production deploy, not the test workflow', () => {
  const c = detectContract([{ path: '.github/workflows/test.yml', text: ci }, { path: '.github/workflows/control-ui.yml', text: pond }], 'main');
  assert.equal(c.prodWorkflow, 'control-ui.yml');
  assert.equal(c.prodJob, 'deploy-hosting');
});

test('a repo with only tests declares no production deploy', () => {
  assert.equal(detectContract([{ path: '.github/workflows/ci.yml', text: ci }], 'main').prodWorkflow, null);
});

test('deploy.yml with several deploy-looking jobs: the whole run is the deploy', () => {
  const c = detectContract([{ path: '.github/workflows/deploy.yml', text: own }], 'main');
  assert.equal(c.prodWorkflow, 'deploy.yml');
});

test('contract check flags missing declaration and missing/inactive/failing webhook', () => {
  const ok = { exists: true, active: true, events: ['check_suite', 'deployment_status', 'pull_request', 'workflow_run'], lastDelivery: 'OK', lastDeliveryOk: true };
  const good = { name: 'Site', contract: { ...EMPTY_CONTRACT, prodWorkflow: 'control-ui.yml' }, workflowFiles: ['control-ui.yml'], hook: ok };
  assert.deepEqual(contractIssues(good), []);
  assert.deepEqual(contractIssues({ ...good, contract: EMPTY_CONTRACT }).map((i) => i.code), ['no_prod_deploy']);
  assert.deepEqual(contractIssues({ ...good, workflowFiles: ['x.yml'] }).map((i) => i.code), ['prod_workflow_missing']);
  assert.deepEqual(contractIssues({ ...good, hook: null }).map((i) => i.code), ['no_webhook']);
  assert.deepEqual(contractIssues({ ...good, hook: { ...ok, active: false } }).map((i) => i.code), ['webhook_inactive']);
  assert.deepEqual(contractIssues({ ...good, hook: { ...ok, events: ['pull_request'] } }).map((i) => i.code), ['webhook_events']);
  assert.deepEqual(contractIssues({ ...good, hook: { ...ok, lastDelivery: '502', lastDeliveryOk: false } }).map((i) => i.code), ['webhook_failing']);
  assert.deepEqual(contractIssues({ ...good, liveWithoutDeployEvent: 13 }).map((i) => i.code), ['live_without_deploy']);
  assert.ok(UNIVERSAL_EVENTS.includes('deploy.failed.prod'));
});

test('webhook plan: create, repair, leave alone; secret is per repo and stable', () => {
  const url = hookUrl('https://op.example/');
  assert.equal(url, 'https://op.example/hooks/github');
  const h = { id: 7, active: true, events: ['check_suite', 'deployment_status', 'pull_request', 'workflow_run'], config: { url } };
  assert.deepEqual(planWebhook([], url), { action: 'create' });
  assert.deepEqual(planWebhook([h], url), { action: 'ok', id: 7 });
  assert.equal(planWebhook([{ ...h, active: false }], url).action, 'update');
  assert.equal(planWebhook([{ ...h, events: ['push'] }], url).action, 'update');
  assert.equal(planWebhook([{ ...h, config: { url: 'https://other' } }], url).action, 'create');
  assert.equal(hookSecret('k', { owner: 'A', name: 'b' }), hookSecret('k', { owner: 'a', name: 'B' }));
  assert.notEqual(hookSecret('k', { owner: 'a', name: 'b' }), hookSecret('k', { owner: 'a', name: 'c' }));
  assert.equal(hookState([h], url, { status: 'OK', code: 200 }).lastDeliveryOk, true);
  assert.equal(hookState([], url, null).exists, false);
});
