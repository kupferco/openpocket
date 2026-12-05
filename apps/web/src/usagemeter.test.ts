import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clampPercent, minutesText, providerLabel, ringDash, ringLabel, ringLevel, RING_C } from './usagemeter';

describe('usage rings', () => {
  it('clamps and levels percents', () => {
    assert.equal(clampPercent(142), 100);
    assert.equal(clampPercent(-3), 0);
    assert.equal(clampPercent(null), 0);
    assert.equal(ringLevel(50), 'ok');
    assert.equal(ringLevel(80), 'warn');
    assert.equal(ringLevel(100), 'over');
    assert.equal(ringLevel(null), 'none');
  });
  it('fills the circle in proportion', () => {
    assert.ok(Math.abs(ringDash(50) - (RING_C / 2)) < 1e-9);
    assert.equal(ringDash(null), 0);
  });
  it('words', () => {
    assert.equal(ringLabel('AI usage', 41.6), 'AI usage: 42 percent of the plan used');
    assert.ok(ringLabel('AI usage', null).includes('no plan limit'));
    assert.equal(minutesText(65), '1h 05m');
    assert.equal(minutesText(9), '9 min');
    assert.equal(providerLabel('openai'), 'OpenAI / ChatGPT');
    assert.equal(providerLabel('mistral'), 'mistral');
  });
});
