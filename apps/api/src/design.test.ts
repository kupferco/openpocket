import { test } from 'node:test';
import assert from 'node:assert/strict';
import { designRules, designFollowUp, DESIGN_BRIEF_PATH } from './design.js';
import { isKind, kindAction } from './kind.js';
import { needsPreview } from './previewrule.js';
import { KIND_RULES } from './taskrules.js';

test('design is a kind with a preview and no deploy by itself', () => {
  assert.equal(isKind('design'), true);
  assert.equal(needsPreview({ files: null, kind: 'design', chosenKind: true }), true);
  assert.equal(KIND_RULES.design.autoDeploy, false);
  assert.equal(KIND_RULES.design.goLive, false);
  assert.match(kindAction('design', ''), /preview/);
});
test('the first run asks for the one brief, not a plan', () => {
  const t = designRules();
  assert.ok(t.includes(DESIGN_BRIEF_PATH));
  assert.match(t, /not a plan/);
});
test('a review round rewrites the single brief', () => {
  const t = designFollowUp('Mock', 'Make the button blue');
  assert.ok(t.includes('Make the button blue'));
  assert.match(t, /Rewrite .*design-brief\.md/);
  assert.match(t, /supersede/);
});
