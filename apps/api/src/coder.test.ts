import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseCoder, claudeEquivalent, costOf, expectedRoundCost, isSmallRound, NO_GROK_KEY, priceOf, type CoderInput } from './coder.js';
import { coderLines, coderSentence } from './usagereport.js';
import { withCoderCost } from './service.js';
import { workflowText } from './onboard.js';
import { SETTING_DEFS } from './settings.js';
import { parse as parseYaml } from 'yaml';

const base: CoderInput = { override: null, grokDefault: false, smallToGrok: true, grokReady: true, op: 'continue', taskType: 'change', kind: 'preview', bigTask: false, effort: 'medium' };

test('routing: small rounds on Grok, large builds, big tasks, planning and heavy kinds on Claude', () => {
  assert.equal(chooseCoder(base).coder, 'grok');
  assert.equal(chooseCoder(base).model, 'grok-code-fast-1');
  assert.equal(chooseCoder({ ...base, op: 'start', effort: 'low' }).coder, 'grok');
  assert.equal(chooseCoder({ ...base, op: 'start', effort: 'high' }).coder, 'claude');
  assert.equal(chooseCoder({ ...base, op: 'start', effort: 'high' }).why, 'large build');
  assert.equal(chooseCoder({ ...base, taskType: 'planning' }).coder, 'claude');
  assert.equal(chooseCoder({ ...base, kind: 'database' }).coder, 'claude');
  assert.equal(chooseCoder({ ...base, kind: 'workflow' }).coder, 'claude');
  assert.equal(chooseCoder({ ...base, bigTask: true }).coder, 'claude');
  assert.equal(isSmallRound({ op: 'continue', taskType: 'change', kind: null, bigTask: false, effort: null }), true);
});

test('routing off: the project default decides; a task override beats everything', () => {
  assert.equal(chooseCoder({ ...base, smallToGrok: false }).coder, 'claude');
  assert.equal(chooseCoder({ ...base, smallToGrok: false, grokDefault: true, op: 'start', effort: 'high' }).coder, 'grok');
  assert.equal(chooseCoder({ ...base, override: 'claude' }).coder, 'claude');
  assert.equal(chooseCoder({ ...base, override: 'grok', taskType: 'planning' }).coder, 'grok');
  assert.equal(chooseCoder({ ...base, override: 'grok' }).why, 'chosen for this task');
  assert.equal(chooseCoder({ ...base, grokModel: 'grok-4' }).model, 'grok-4');
});

test('Grok not set up: Claude runs; it says so only when Grok was asked for', () => {
  const routed = chooseCoder({ ...base, grokReady: false });
  assert.deepEqual([routed.coder, routed.fallback], ['claude', null]);
  const asked = chooseCoder({ ...base, grokReady: false, override: 'grok' });
  assert.deepEqual([asked.coder, asked.fallback, asked.model], ['claude', NO_GROK_KEY, '']);
  assert.equal(chooseCoder({ ...base, grokReady: false, smallToGrok: false, grokDefault: true }).fallback, NO_GROK_KEY);
});

test('prices: Grok rounds cost a fraction of the same tokens on Claude', () => {
  assert.equal(priceOf('xai/grok-code-fast-1')?.output, 1.5);
  assert.equal(priceOf('claude-sonnet-4-5')?.input, 3);
  assert.equal(priceOf('claude-opus-4-1')?.input, 5);
  assert.equal(priceOf('mystery'), null);
  assert.equal(costOf('grok-code-fast-1', { inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 1e6 }), 1.72);
  assert.equal(costOf('unknown', { inputTokens: 1 }), null);
  const e = expectedRoundCost();
  assert.ok(e.grok > 0 && e.claude / e.grok > 8, `expected Grok much cheaper: ${JSON.stringify(e)}`);
  assert.equal(claudeEquivalent({ outputTokens: 1e6 }), 15);
});

test('usage: entries name their agent, Grok gets a price when it reported none, an attempt counts as Grok', () => {
  const out = withCoderCost({ coder: 'grok', usage: [
    { kind: 'session', model: 'grok-code-fast-1', inputTokens: 1e6, outputTokens: 0, costUsd: null },
    { kind: 'resolve', model: 'claude-sonnet-4-5', inputTokens: 10, costUsd: 0.5 },
  ] });
  assert.deepEqual(out.map((u) => [u.coder, u.costUsd]), [['grok', 0.2], ['claude', 0.5]]);
  const fell = withCoderCost({ coder: 'claude', usage: [{ kind: 'session', costUsd: 1 }, { kind: 'attempt', model: 'grok-code-fast-1', outputTokens: 1e6 }] });
  assert.deepEqual(fell.map((u) => [u.kind, u.coder, u.costUsd]), [['session', 'claude', 1], ['attempt', 'grok', 1.5]]);
  assert.deepEqual(withCoderCost({ usage: [{ kind: 'session', costUsd: 2 }] }).map((u) => u.coder), ['claude']);
});

test('usage page: one line per agent with the Claude equivalent', () => {
  const lines = coderLines([
    { coder: 'grok', model: 'grok-code-fast-1', runs: 4, inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.17, durationMs: 0 },
    { coder: 'claude', model: 'claude-sonnet-4-5', runs: 2, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 3, durationMs: 0 },
    { coder: 'claude', model: null, runs: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1, durationMs: 0 },
  ]);
  assert.deepEqual(lines.map((l) => [l.coder, l.runs, l.costUsd]), [['grok', 4, 0.17], ['claude', 3, 4]]);
  assert.equal(lines[0]!.claudeEquivalentUsd, 1.8);
  assert.equal(lines[1]!.claudeEquivalentUsd, 4);
  assert.match(coderSentence(lines[0]!), /^Grok did 4 runs for about \$0\.17; the same tokens on Claude would be about \$1\.80\.$/);
  assert.equal(coderSentence(lines[1]!), 'Claude did 3 runs for about $4.00.');
});

test('workflow: a Grok round runs opencode, Claude Code takes over when it fails, the report names the agent', () => {
  const text = workflowText();
  const wf = parseYaml(text) as { on: { workflow_dispatch: { inputs: Record<string, { default?: string }> } }; jobs: { task: { steps: { id?: string; if?: string; env?: Record<string, string>; run?: string }[] } } };
  // GitHub allows 10 inputs, so a Grok round is a grok model in the model input (OP #536's), not an input of its own.
  assert.equal(wf.on.workflow_dispatch.inputs.agent, undefined);
  assert.ok(Object.keys(wf.on.workflow_dispatch.inputs).length <= 10);
  const steps = wf.jobs.task.steps;
  const grok = steps.find((s) => s.id === 'grok')!;
  const claude = steps.find((s) => s.id === 'claude')!;
  assert.equal(grok.if, "startsWith(inputs.model, 'grok')");
  assert.equal(grok.env?.OP_MODEL, '${{ inputs.model }}');
  assert.equal(grok.env?.XAI_API_KEY, '${{ secrets.XAI_API_KEY }}');
  assert.match(grok.run!, /opencode run --model "xai\/\$OP_MODEL" --format json/);
  assert.match(grok.run!, /give_up "no XAI_API_KEY secret in the repo"/);
  // Same instructions for both agents, user text only through env.
  assert.ok(grok.env?.OP_PROMPT?.includes('OpenPocket-Safe:'));
  assert.ok(!grok.run!.includes('inputs.brief'));
  assert.equal(claude.if, "!startsWith(inputs.model, 'grok') || steps.grok.outputs.ok != 'true'");
  // Claude never gets a Grok model: as the fallback it runs on Sonnet.
  assert.match(text, /--model "\$\{\{ !startsWith\(inputs\.model, 'grok'\) && inputs\.model \|\| 'claude-sonnet-/);
  assert.ok(steps.findIndex((s) => s.id === 'grok') < steps.findIndex((s) => s.id === 'claude'));
  assert.equal(steps.find((s) => s.id === 'sync')!.if, "steps.session.outputs.outcome == 'success'");
  assert.match(text, /coder:\$coder, coderModel:\$coderModel, coderFallback:\$coderFallback/);
  assert.match(text, /\.kind = "attempt"/);
});

test('settings: the two coding agent switches, routing on and Claude as the default', () => {
  const by = Object.fromEntries(SETTING_DEFS.filter((d) => d.group === 'Agents').map((d) => [d.key, d.default]));
  assert.deepEqual(by, { coder_small_to_grok: true, coder_grok_default: false });
});
