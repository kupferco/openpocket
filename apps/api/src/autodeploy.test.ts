import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoDeployVerdict, flagsUnsafe, type AutoDeployInput } from './autodeploy.js';

const ok: AutoDeployInput = {
  autoDeploy: true, taskType: 'change', kind: 'preview', kindAlso: [], state: 'pr_open', runActive: false, checks: 'passed', previewDeploy: null,
  conflicts: false, schemaWait: false, manual: false, agentSteps: [], agentSafe: null, resumeDeploy: false,
};

test('setting off keeps today\'s behaviour: nothing deploys by itself', () => {
  assert.equal(autoDeployVerdict({ ...ok, autoDeploy: false }).go, false);
});

test('setting on deploys a passing task with no code', () => {
  assert.equal(autoDeployVerdict(ok).go, true);
  assert.equal(autoDeployVerdict({ ...ok, state: 'preview_ready', agentSafe: 'Safe to merge, only a label changed.' }).go, true);
});

test('failing or running checks block it', () => {
  assert.equal(autoDeployVerdict({ ...ok, checks: 'failed' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, checks: 'running' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, checks: null }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, previewDeploy: 'running' }).go, false);
});

test('conflicts block it', () => {
  const v = autoDeployVerdict({ ...ok, conflicts: true });
  assert.equal(v.go, false);
});

test('manual steps or a not-safe note block it', () => {
  assert.equal(autoDeployVerdict({ ...ok, agentSteps: ['Run `x`'] }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, manual: true }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, agentSafe: 'Not safe to merge until the key is rotated.' }).go, false);
});

test('still running, planning, queued or waiting on a database approval: no', () => {
  assert.equal(autoDeployVerdict({ ...ok, runActive: true }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, taskType: 'planning' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, state: 'prod_queued' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, state: 'merged' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, schemaWait: true }).go, false);
});

test('safe notes are not mistaken for warnings', () => {
  assert.ok(!flagsUnsafe("Spike only, doesn't touch the app, safe to merge."));
  assert.ok(flagsUnsafe("It isn't safe to merge yet."));
});

test('database and workflow kinds never auto-deploy, also as "also", planning and unknown neither', () => {
  assert.equal(autoDeployVerdict({ ...ok, kind: 'review' }).go, true);
  assert.equal(autoDeployVerdict({ ...ok, kind: 'database' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, kind: 'workflow' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, kindAlso: ['database'] }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, kindAlso: ['workflow'] }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, kind: 'planning' }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, kind: null }).go, false);
});

test('handed over: with autopilot on for the project, the hard-coded auto-deploy does nothing', () => {
  assert.equal(autoDeployVerdict({ ...ok, autopilotOn: true }).go, false);
  assert.equal(autoDeployVerdict({ ...ok, autopilotOn: false }).go, true);
});
