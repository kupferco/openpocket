import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { branchDeploys, cloudStep, previewPlace } from './previewplace.js';

const mac = { machineKey: 'machine:3', machineLabel: 'Office Mac Air' };

test('workflow_dispatch on release/* or any other branch deploys nothing', () => {
  for (const branch of ['release/51-optimizing-ai-and-actions-usage', 'feat/x', 'wip/a', 'drafts/b', 'anything']) {
    assert.equal(branchDeploys({ branch, event: 'workflow_dispatch' }), 'none');
    assert.equal(branchDeploys({ branch, event: 'push' }), 'none');
  }
  assert.equal(branchDeploys({ branch: 'main', event: 'push' }), 'production');
  assert.equal(branchDeploys({ branch: 'staging', event: 'workflow_dispatch' }), 'staging');
});

test('the workflows match the rule: no viber-staging fallback, deploy only from main and staging', () => {
  const own = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const deploy = own.slice(own.indexOf('\n  deploy:\n'), own.indexOf('\n  # One preview per OpenPocket task'));
  assert.match(deploy, /\(github\.ref_name == 'main' \|\| github\.ref_name == 'staging'\)/);
  assert.doesNotMatch(deploy, /viber-staging/);
  const tpl = readFileSync(new URL('../../../templates/deploy-cloudrun.yml', import.meta.url), 'utf8');
  assert.match(tpl, /\(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\) && github\.ref_name == 'main'/);
});

test('a preview on a local machine creates no cloud deploy', () => {
  const p = previewPlace({ choice: null, ...mac, machineStatus: 'online' });
  assert.equal(p.where, 'machine');
  assert.equal(p.cloudDeploy, false);
  assert.equal(p.offerCloud, false);
});

test('an unavailable machine says so and offers the cloud, still without a cloud deploy', () => {
  const p = previewPlace({ choice: 'machine', ...mac, machineStatus: 'offline' });
  assert.equal(p.text, 'Office Mac Air is offline. Switch Preview to cloud in Runs with to see it now.');
  assert.equal(p.offerCloud, true);
  assert.equal(p.cloudDeploy, false);
  assert.match(previewPlace({ choice: null, ...mac, machineStatus: 'asleep' }).text, /asleep/);
  assert.match(previewPlace({ choice: null, ...mac, machineStatus: 'disabled' }).text, /disabled/);
});

test('switching to cloud creates the cloud preview, switching back deletes it', () => {
  const local = previewPlace({ choice: 'machine', ...mac, machineStatus: 'offline' });
  const cloud = previewPlace({ choice: 'cloud', ...mac, machineStatus: 'offline' });
  assert.equal(cloud.cloudDeploy, true);
  assert.equal(cloudStep(local, cloud), 'create');
  assert.equal(cloudStep(cloud, local), 'delete');
  assert.equal(cloudStep(local, local), 'none');
});

test('labels come from taskrules and the screens do not type them', () => {
  for (const f of ['../../web/src/features.tsx', '../../web/src/App.tsx']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, />Show it in the cloud instead</);
    assert.doesNotMatch(src, />Move it back to /);
  }
  assert.equal(previewPlace({ choice: null, ...mac, machineStatus: 'offline' }).text, 'Office Mac Air is offline. Switch Preview to cloud in Runs with to see it now.');
});

test('switching back deletes the cloud preview: the cleanup job runs when op-github-preview comes off', () => {
  const own = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const cleanup = own.slice(own.indexOf('\n  preview-cleanup:\n'));
  assert.match(cleanup, /github\.event\.action == 'unlabeled' && github\.event\.label\.name == 'op-github-preview'/);
  assert.match(cleanup, /gcloud run services delete/);
  assert.match(cleanup, /DROP DATABASE IF EXISTS/);
});

test('a label event that starts nothing never shares the pull request group (it cancelled the real checks run)', () => {
  for (const f of ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    const group = src.split('\n').find((l) => l.startsWith('  group: ${{ github.event_name == \'pull_request\''))!;
    assert.match(group, /labeled' && github\.event\.label\.name != 'op-preview'/);
    assert.match(group, /unlabeled' && github\.event\.label\.name != 'op-light'/);
    const cancel = src.split('\n').find((l) => l.startsWith('  cancel-in-progress: ${{ github.event_name == \'pull_request\''))!;
    assert.match(cancel, /label\.name != 'op-preview'/);
  }
});
