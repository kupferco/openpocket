import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeTarget } from './mergebase.js';
import { workflowText } from './onboard.js';

test('two projects with a feature-branch PR both merge the PR base', () => {
  assert.equal(mergeTarget('main', 'release/98-x'), 'release/98-x');
  assert.equal(mergeTarget('trunk', 'release/7-y'), 'release/7-y');
});
test('without a base the default branch is merged', () => {
  assert.equal(mergeTarget('main', null), 'main');
  assert.equal(mergeTarget('main', undefined), 'main');
  assert.equal(mergeTarget('main', ' '), 'main');
});
test('the workflow, its onboarded copy and the agent merge the PR base (FROM / p.base)', () => {
  const live = readFileSync(new URL('../../../.github/workflows/openpocket.yml', import.meta.url), 'utf8');
  for (const text of [live, workflowText()]) {
    assert.match(text, /git fetch origin "\$FROM"/);
    assert.match(text, /merge \$FROM into \$BRANCH/);
    assert.match(text, /steps\.merge\.outputs\.into/);
  }
  const agent = readFileSync(new URL('../../agent/openpocket-agent.mjs', import.meta.url), 'utf8');
  assert.match(agent, /origin\/\$\{p\.base\}`\]/);
});
