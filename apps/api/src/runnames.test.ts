import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deployRunName, featureMergeSubject, featureTitle, goingLiveName, prodDeployName, runIsTaskRef, taskRunName } from './runnames.js';
import { stagingPullTitle } from './staging.js';
import { withRunName } from './tasktitle.js';

test('names: kind first, then the human ref, then the title', () => {
  assert.equal(taskRunName('OP-711', 'One-off SQL to clear legacy features'), 'Task OP-711 · One-off SQL to clear legacy features');
  assert.equal(taskRunName('OP-711', 'Fix it', { followUp: true }), 'Task OP-711 · follow-up · Fix it');
  assert.equal(featureTitle('OP-F74', 'More feature board updates'), 'Feature OP-F74 · More feature board updates');
  assert.equal(goingLiveName('OP-F74', 'More feature board updates', 'main'), 'Going live · Feature OP-F74 · More feature board updates · to main');
  assert.equal(prodDeployName('Feature OP-F74 · X'), 'Prod deploy · Feature OP-F74 · X');
  assert.equal(featureMergeSubject('OP-F74', 'X', 'main'), 'Feature OP-F74 · X · to main');
  assert.equal(stagingPullTitle('OP-F74', 'X'), 'Feature OP-F74 · X · to staging');
});

test('a coding run is found by its ref, follow-ups too, and not by a longer ref', () => {
  assert.ok(runIsTaskRef('Task OP-711 · Fix it', 'OP-711'));
  assert.ok(runIsTaskRef('Task OP-711 · follow-up · Fix it', 'OP-711'));
  assert.ok(!runIsTaskRef('Task OP-7111 · Fix it', 'OP-711'));
  assert.ok(!runIsTaskRef('Task OP-711 · Fix it', null));
});

test('the deploy workflows, the app template and onboarding share one run-name', () => {
  for (const f of ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml']) {
    assert.ok(readFileSync(new URL(f, import.meta.url), 'utf8').includes(`run-name: "${deployRunName()}"`), f);
  }
  const coding = readFileSync(new URL('../../../.github/workflows/openpocket.yml', import.meta.url), 'utf8');
  assert.match(coding, /^run-name: "\$\{\{ inputs\.title \}\}"$/m);
  assert.match(readFileSync(new URL('./onboard.ts', import.meta.url), 'utf8'), /run-name: "\\\$\{\{ inputs\.title \}\}"/);
});

test('an app that has the previous run-name gets the current one; its own is kept', () => {
  const cur = deployRunName();
  const old = readFileSync(new URL('./runnames.ts', import.meta.url), 'utf8').includes('PREVIOUS_DEPLOY_RUN_NAME');
  assert.ok(old);
  assert.equal(withRunName('name: X\nrun-name: mine\n'), null);
  assert.ok(withRunName('name: X\n')!.includes(cur));
});

test('a pull-request run says Preview only when it builds one', () => {
  const e = deployRunName();
  assert.ok(e.includes(`contains(github.event.pull_request.labels.*.name, 'op-preview') && 'Preview' || 'Checks'`));
  assert.ok(!e.includes(`'Cleanup' || 'Preview'`));
});
