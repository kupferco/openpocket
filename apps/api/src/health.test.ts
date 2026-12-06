import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { alertText, evaluateHealth } from './health.js';
import { DEFAULT_LIMITS, RateWindow, parseKill, resolveLimits, killMessage, warmRoom } from './userlimits.js';

const ok = { dbOk: true, sweepAgeMs: 30_000, failedWebhooks: 0, killSwitchOn: false, uptimeMs: 3_600_000 };

describe('health', () => {
  it('is fine when all is quiet, and a kill switch is a note, not a problem', () => {
    assert.deepEqual(evaluateHealth(ok), { ok: true, problems: [], notes: [] });
    assert.equal(evaluateHealth({ ...ok, killSwitchOn: true }).ok, true);
  });
  it('names each problem', () => {
    const r = evaluateHealth({ ...ok, dbOk: false, sweepAgeMs: 10 * 60_000, failedWebhooks: 2 });
    assert.equal(r.ok, false);
    assert.equal(r.problems.length, 3);
  });
  it('a fresh start has no sweep yet and is not a problem for 5 minutes', () => {
    assert.equal(evaluateHealth({ ...ok, sweepAgeMs: null, uptimeMs: 60_000 }).ok, true);
    assert.equal(evaluateHealth({ ...ok, sweepAgeMs: null, uptimeMs: 600_000 }).ok, false);
  });
  it('alerts once per change and once on recovery', () => {
    const bad = evaluateHealth({ ...ok, dbOk: false });
    const a = alertText(null, bad);
    assert.match(a.text!, /needs a look/);
    assert.equal(alertText(a.key, bad).text, null);
    assert.match(alertText(a.key, evaluateHealth(ok)).text!, /healthy again/);
    assert.equal(alertText(null, evaluateHealth(ok)).text, null);
  });
});

describe('limits added for sign-up (OP #727)', () => {
  it('has the first numbers', () => {
    assert.deepEqual([DEFAULT_LIMITS.concurrentRuns, DEFAULT_LIMITS.tasksPerDay, DEFAULT_LIMITS.projects, DEFAULT_LIMITS.warmSlots, DEFAULT_LIMITS.signupsPerHour], [2, 20, 5, 2, 10]);
  });
  it('the org overrides the instance and the user overrides the org', () => {
    assert.equal(resolveLimits({ projects: 6 }, undefined, { projects: 9 }).projects, 9);
    assert.equal(resolveLimits({ projects: 6 }, { projects: 12 }, { projects: 9 }).projects, 12);
  });
  it('warm room counts the user\'s other projects', () => {
    assert.equal(warmRoom(DEFAULT_LIMITS, 0), 2);
    assert.equal(warmRoom(DEFAULT_LIMITS, 1), 1);
    assert.equal(warmRoom(DEFAULT_LIMITS, 5), 0);
  });
  it('sign-up window: 10 an hour per address, others unaffected', () => {
    const w = new RateWindow(3_600_000);
    for (let i = 0; i < 10; i++) assert.equal(w.take('1.2.3.4', 10, i), null);
    assert.ok((w.take('1.2.3.4', 10, 11) ?? 0) > 0);
    assert.equal(w.take('5.6.7.8', 10, 11), null);
    assert.equal(w.take('1.2.3.4', 10, 3_600_100), null);
  });
  it('kill switch parses junk safely and speaks plainly', () => {
    assert.equal(parseKill(undefined).on, false);
    assert.equal(parseKill({ on: 'yes' }).on, false);
    assert.match(killMessage(parseKill({ on: true, reason: 'runaway loop' })), /paused on this instance: runaway loop/);
  });
});
