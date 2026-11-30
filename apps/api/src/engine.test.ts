import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSubscriptionAllowed, engineFor, engineName, fakeEngine, registerEngine, unregisterEngine, CLAUDE_ACTIONS } from './engine.js';

test('engine selection reads the task column, then the project, then the default', () => {
  assert.equal(engineName({ engine: 'copilot' }, { engine: 'claude_actions' }), 'copilot');
  assert.equal(engineName({ engine: null }, { engine: 'copilot' }), 'copilot');
  assert.equal(engineName({ engine: null }, { engine: null }), CLAUDE_ACTIONS);
});

test('an engine that is not registered says so in plain words', () => {
  assert.throws(() => engineFor({ engine: 'nope' }, { engine: null }), /"nope" engine, which isn't available/);
});

test('a registered fake engine is chosen by the column and records the calls', async () => {
  const fake = fakeEngine('fake');
  registerEngine(fake);
  try {
    const e = engineFor({ engine: 'fake' }, { engine: null });
    await e.start({} as never, { id: 7 } as never, { text: 'do it' });
    await e.continue({} as never, { id: 7 } as never, { text: 'more' });
    assert.deepEqual(await e.stop({} as never, { id: 7 } as never), { outcome: 'stopped' });
    assert.deepEqual(fake.calls.map((c) => c.op), ['start', 'continue', 'stop']);
    fake.failStart = new Error('boom');
    await assert.rejects(e.start({} as never, { id: 8 } as never, { text: 'x' }), /boom/);
  } finally {
    unregisterEngine('fake');
  }
});

test('a subscription token needs ALLOW_SUBSCRIPTION_TOKEN; an API key never does', () => {
  assert.throws(() => assertSubscriptionAllowed('sk-ant-oat01-abc', false), /ALLOW_SUBSCRIPTION_TOKEN/);
  assert.doesNotThrow(() => assertSubscriptionAllowed('sk-ant-oat01-abc', true));
  assert.doesNotThrow(() => assertSubscriptionAllowed('sk-ant-api03-abc', false));
});
