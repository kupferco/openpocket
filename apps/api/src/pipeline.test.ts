import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasDeployWorkflow, knownNoPipeline, setPipelineForTest } from './pipeline.js';

test('pipeline absent: README-only repo or CI-only workflows', () => {
  assert.equal(hasDeployWorkflow([]), false);
  assert.equal(hasDeployWorkflow([{ path: '.github/workflows/ci.yml', text: 'name: ci' }]), false);
});

test('pipeline present: deploy.yml or a workflow reporting a deploy', () => {
  assert.equal(hasDeployWorkflow([{ path: '.github/workflows/deploy.yml', text: 'name: x' }]), true);
  assert.equal(hasDeployWorkflow([{ path: '.github/workflows/ship.yml', text: 'uses: acme/webapp/.github/actions/report@main' }]), true);
  assert.equal(hasDeployWorkflow([{ path: '.github/workflows/ship.yml', text: 'curl $URL/hooks/deploy' }]), true);
});

test('the sync check says no pipeline only after a detection found none', () => {
  assert.equal(knownNoPipeline('a/unknown'), false);
  setPipelineForTest('a/none', false);
  setPipelineForTest('a/has', true);
  assert.equal(knownNoPipeline('a/none'), true);
  assert.equal(knownNoPipeline('a/has'), false);
});
