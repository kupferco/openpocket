import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deployRunName, hasTaskPrefix, mergeSubject, prefixTitle, withRunName } from './tasktitle.js';

test('title: prefixed with the task number', () => {
  assert.equal(prefixTitle(29, 'Batch and queue prod deploys'), 'OpenPocket #29: Batch and queue prod deploys');
});

test('title: never double-prefixed, a wrong number is replaced', () => {
  assert.equal(prefixTitle(29, 'OpenPocket #29: Batch'), 'OpenPocket #29: Batch');
  assert.equal(prefixTitle(29, prefixTitle(29, 'Batch')), 'OpenPocket #29: Batch');
  assert.equal(prefixTitle(30, 'OpenPocket #29: Batch'), 'OpenPocket #30: Batch');
  assert.equal(prefixTitle(5, 'OpenPocket #4, #5: Batch'), 'OpenPocket #5: Batch');
  assert.ok(hasTaskPrefix('OpenPocket #1: x') && !hasTaskPrefix('Fix OpenPocket #1 bug'));
});

test('merge subject: one task, and a batch listing every number', () => {
  assert.equal(mergeSubject([29], 'OpenPocket #29: Batch', 27), 'OpenPocket #29: Batch (#27)');
  assert.equal(mergeSubject([29, 30, 34], 'Third', 40), 'OpenPocket #29, #30, #34: Third (#40)');
});

test('run name: uses PR title or commit message, falls back to the default', () => {
  const rn = deployRunName();
  assert.match(rn, /Preview/);
  assert.match(rn, /Deploy prod/);
  assert.match(rn, /Deploy staging/);
  assert.match(rn, /contains\(github\.event\.pull_request\.title, 'OpenPocket #'\)/);
  assert.match(rn, /\|\| github\.workflow \}\}$/);
});

test('run name is added to a workflow without one, once', () => {
  const out = withRunName('name: Deploy\n\non:\n  push: {}\n')!;
  assert.match(out, /^name: Deploy\nrun-name: "\$\{\{/);
  assert.equal(withRunName(out), null);
  assert.equal(withRunName('name: X\nrun-name: mine\n'), null);
  assert.equal(withRunName('on: push\n'), null);
});

test('OpenPocket\'s deploy workflow and the app template carry the run name', () => {
  for (const f of ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml']) {
    assert.ok(readFileSync(new URL(f, import.meta.url), 'utf8').includes(`run-name: "${deployRunName()}"`), f);
  }
});
