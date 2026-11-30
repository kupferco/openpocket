import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { actionsAlerts, moneyAlerts, moneyStatus, parseLimit, pauseReason, pauseReasonFor, PAUSE_TEXT } from './usagelimits.js';
import { budgetStatus } from './actionsbilling.js';

describe('money limit', () => {
  it('is ok below 80%, warns at 80%, pauses at 100%', () => {
    assert.equal(moneyStatus(79, 100).level, 'ok');
    assert.equal(moneyStatus(80, 100).level, 'warn80');
    assert.equal(moneyStatus(100, 100).level, 'over');
    assert.equal(moneyStatus(130, 100).percent, 130);
  });
  it('treats a zero limit as reached, never as unlimited', () => {
    assert.equal(moneyStatus(0, 0).level, 'over');
  });
  it('accepts only sensible raised limits', () => {
    assert.equal(parseLimit(150), 150);
    assert.equal(parseLimit('250.5'), 250.5);
    for (const bad of [0, -5, NaN, Infinity, 'abc', null, 1e9]) assert.equal(parseLimit(bad), null);
  });
});

describe('pause reason', () => {
  const ok = moneyStatus(10, 100);
  const over = moneyStatus(100, 100);
  it('is none under both limits', () => assert.equal(pauseReason(ok, { level: 'warn95' }), null));
  it('says monthly usage limit', () => assert.equal(pauseReason(over, null)?.text, 'Paused: monthly usage limit reached'));
  it('says GitHub Actions budget', () => assert.equal(pauseReason(ok, { level: 'over' })?.text, PAUSE_TEXT.actions));
  it('puts the money limit first when both are over', () => assert.equal(pauseReason(over, { level: 'over' })?.kind, 'monthly'));
});

describe('alerts', () => {
  it('sends 80% then 100% for money, keyed per month', () => {
    assert.deepEqual(moneyAlerts(moneyStatus(50, 100), '2026-11'), []);
    assert.deepEqual(moneyAlerts(moneyStatus(85, 100), '2026-11').map((a) => a.key), ['money:2026-11:80']);
    const over = moneyAlerts(moneyStatus(101, 100), '2026-11');
    assert.deepEqual(over.map((a) => a.key), ['money:2026-11:80', 'money:2026-11:100']);
    assert.equal(over[1]!.status, 'Paused: monthly usage limit reached');
  });
  it('sends 50, 80, 95 and 100 for Actions, and a projected run-out', () => {
    const now = new Date('2026-11-10T00:00:00Z');
    const b = budgetStatus(30, 60, now); // 50% after 9.5 days: projected to run out
    const keys = actionsAlerts(b, '2026-11-01').map((a) => a.key);
    assert.ok(keys.includes('actions:2026-11-01:50'));
    assert.ok(keys.some((k) => k.includes(':runout:')));
    const over = actionsAlerts(budgetStatus(61, 60, now), '2026-11-01');
    assert.equal(over.at(-1)!.status, 'Paused: GitHub Actions budget reached');
    for (const p of [50, 80, 95, 100]) assert.ok(over.some((a) => a.key === `actions:2026-11-01:${p}`));
  });
});

describe('pause reason per run target (Q9)', () => {
  const ok = moneyStatus(10, 100);
  const over = moneyStatus(100, 100);
  const actionsOut = { level: 'over' as const };
  it('holds a GitHub run on either limit', () => {
    assert.equal(pauseReasonFor('github', ok, actionsOut)?.kind, 'actions');
    assert.equal(pauseReasonFor('github', over, null)?.kind, 'monthly');
  });
  it('lets an own-machine run continue when only the Actions budget is out', () => {
    assert.equal(pauseReasonFor('local_api_key', ok, actionsOut), null);
    assert.equal(pauseReasonFor('local_subscription', ok, actionsOut), null);
  });
  it('holds an API-key machine on the money limit but never a subscription machine', () => {
    assert.equal(pauseReasonFor('local_api_key', over, actionsOut)?.kind, 'monthly');
    assert.equal(pauseReasonFor('local_subscription', over, actionsOut), null);
  });
});
