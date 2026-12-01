import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENTS, checkRunsWith, featureModel, featureStageOf, FEATURE_STAGES, runsWithLock } from './featureruns.js';

test('the agents are listed and Grok is shown as not connected yet', () => {
  assert.deepEqual(AGENTS.map((a) => a.label), ['Claude Sonnet 5.5', 'Claude Opus 5.5', 'Claude Haiku 5.5', 'GitHub Copilot', 'OpenAI Codex', 'Google Gemini', 'Grok']);
  assert.deepEqual(AGENTS.filter((a) => !a.connected).map((a) => a.id), ['grok']);
});

test('unknown or unconnected machines and agents are refused; the agent never needs a machine', () => {
  assert.match(checkRunsWith({ agent: 'grok' }) ?? '', /not connected/);
  assert.ok(checkRunsWith({ agent: 'nope' }));
  assert.match(checkRunsWith({ machine: 'cloud' }) ?? '', /not connected/);
  assert.ok(checkRunsWith({ machine: 'bad' }));
  assert.equal(checkRunsWith({ machine: 'machine:3', agent: 'claude-opus' }), null);
  assert.equal(checkRunsWith({ machine: 'github' }), null);
  assert.equal(checkRunsWith({ agent: 'codex' }), null);
});

test('Runs with is locked while a task of the feature runs', () => {
  assert.match(runsWithLock([{ runActive: false }, { runActive: true }]) ?? '', /Locked/);
  assert.equal(runsWithLock([{ runActive: false }]), null);
});

test('only Sonnet and Opus pin a model', () => {
  assert.equal(featureModel('claude-opus'), 'opus');
  assert.equal(featureModel('claude-sonnet'), 'sonnet');
  assert.equal(featureModel('codex'), null);
  assert.equal(featureModel(null), 'sonnet');
});

test('a task in a feature has seven stage chips, never Live, To staging or Going live', () => {
  assert.deepEqual(FEATURE_STAGES.map((s) => s.label), ['Needs action', 'Coding', 'Checking', 'Previewing', 'Awaiting', 'Paused', 'In feature']);
});

test('approving moves a task to In feature; deploy stages fold into it', () => {
  assert.equal(featureStageOf('in_feature', 'waiting'), 'in_feature');
  assert.equal(featureStageOf('in_feature', 'live'), 'in_feature');
  assert.equal(featureStageOf('waiting', 'coding'), 'coding');
  assert.equal(featureStageOf('waiting', 'waiting'), 'waiting');
  assert.equal(featureStageOf('waiting', 'paused'), 'paused');
  assert.equal(featureStageOf('waiting', 'deploying'), 'in_feature');
  assert.equal(featureStageOf('waiting', 'staging'), 'in_feature');
  assert.equal(featureStageOf(null, null), 'waiting');
});
