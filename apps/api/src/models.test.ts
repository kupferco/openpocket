import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { chooseRunModel, modelLabel, runModelId, RUN_MODELS } from './models.js';
import { WORKFLOW } from './onboard.js';
import { defaultSettings } from './settings.js';

test('runs use Sonnet unless the project or the machine picked Opus (OP #536)', () => {
  assert.equal(chooseRunModel({}), 'sonnet');
  assert.equal(chooseRunModel({ machine: null, projectOpus: false }), 'sonnet');
  assert.equal(chooseRunModel({ machine: null, projectOpus: true }), 'opus');
  assert.equal(chooseRunModel({ machine: 'opus', projectOpus: false }), 'opus');
  assert.equal(chooseRunModel({ machine: 'sonnet', projectOpus: true }), 'sonnet');
  assert.equal(chooseRunModel({ machine: 'other' as never, projectOpus: null }), 'sonnet');
  assert.equal(defaultSettings().run_on_opus, false);
  assert.match(runModelId('sonnet'), /^claude-sonnet-/);
  assert.match(runModelId('opus'), /^claude-opus-/);
});

test('model ids read as plain names', () => {
  assert.equal(modelLabel('claude-sonnet-5-5'), 'Sonnet 5.5');
  assert.equal(modelLabel('claude-opus-4-1-20250805'), 'Opus 4.1');
  assert.equal(modelLabel('claude-3-5-sonnet-20241022'), 'Sonnet');
  assert.equal(modelLabel('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(modelLabel('sonnet'), 'Sonnet');
  assert.equal(modelLabel('gpt-x'), 'gpt-x');
  assert.equal(modelLabel(null), null);
  assert.equal(modelLabel(''), null);
});

test('the task workflow takes the model as an input and passes it to every session', () => {
  const wf = parse(WORKFLOW) as { on: { workflow_dispatch: { inputs: Record<string, { default?: string }> } } };
  const inputs = wf.on.workflow_dispatch.inputs;
  // GitHub allows at most 10 workflow_dispatch inputs.
  assert.ok(Object.keys(inputs).length <= 10, `${Object.keys(inputs).length} inputs`);
  assert.equal(inputs.model?.default, RUN_MODELS.sonnet.id);
  const sessions = WORKFLOW.split('claude_args: >-').length - 1;
  assert.ok(sessions >= 3);
  // A grok model in the input is a Grok round (OP #535); Claude sessions then fall back to Sonnet.
  assert.equal(WORKFLOW.split(`--model "\${{ !startsWith(inputs.model, 'grok') && inputs.model || '${RUN_MODELS.sonnet.id}' }}"`).length - 1, sessions);
  assert.doesNotMatch(WORKFLOW, /modelUsage \/\/ \{\}\) \| keys \| first/);
});
