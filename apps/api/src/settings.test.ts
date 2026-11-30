import test from 'node:test';
import assert from 'node:assert/strict';
import { SETTING_DEFS, DEADLINE_KEYS, defaultSettings, resolveSettings, parseSetting, legacyValues, autopilotFrom } from './settings.js';
import { DEFAULT_AUTOPILOT, OWNER_AUTOPILOT } from './autopilot.js';
import { checkPatch } from './repos/settings.js';

const quiet = () => undefined;

test('every key has a default of the right type', () => {
  const d = defaultSettings();
  for (const def of SETTING_DEFS) {
    assert.ok(def.key in d);
    assert.equal(parseSetting(def.key, def.default), def.default, def.key);
  }
  assert.equal(new Set(SETTING_DEFS.map((x) => x.key)).size, SETTING_DEFS.length);
});

test('deadline defaults are the agreed minutes', () => {
  const d = defaultSettings();
  assert.deepEqual(DEADLINE_KEYS.map((k) => d[k]), [15, 15, 15, 10, 10, 10, 10]);
  assert.equal(d.notify_live, false);
});

test('invalid values fall back to the default and are logged', () => {
  const logs: string[] = [];
  const s = resolveSettings({ deadline_checks: -3, deadline_preview: 'x', risk_limit: 7, notify_live: 'yes', deadline_staging: 20, nope: 1 }, (m) => logs.push(m));
  assert.equal(s.deadline_checks, 15);
  assert.equal(s.deadline_preview, 15);
  assert.equal(s.risk_limit, DEFAULT_AUTOPILOT.riskThreshold);
  assert.equal(s.notify_live, false);
  assert.equal(s.deadline_staging, 20);
  assert.equal(logs.length, 5);
});

test('missing settings use defaults without logging', () => {
  const logs: string[] = [];
  assert.deepEqual(resolveSettings({}, (m) => logs.push(m)), defaultSettings());
  assert.equal(logs.length, 0);
});

test('existing autopilot, and risk limit read back unchanged', () => {
  for (const ap of [DEFAULT_AUTOPILOT, OWNER_AUTOPILOT]) {
    const s = resolveSettings(legacyValues({ autopilot: ap }), quiet);
    assert.deepEqual(autopilotFrom(s), ap);
  }
});

test('a patch with an unknown key or bad value is refused', () => {
  assert.deepEqual(checkPatch({ deadline_checks: 30 }), { deadline_checks: 30 });
  assert.throws(() => checkPatch({ bogus: 1 }));
  assert.throws(() => checkPatch({ deadline_checks: 0 }));
  assert.throws(() => checkPatch({ notify_live: 1 }));
});

test('the GitHub production approval is an opt-in, off by default, and follows the project column', () => {
  assert.equal(defaultSettings().github_prod_approval, false);
  const base = { autopilot: autopilotFrom(defaultSettings()) };
  assert.equal(resolveSettings(legacyValues({ ...base, prodApproval: 'voice_confirm' })).github_prod_approval, false);
  assert.equal(resolveSettings(legacyValues({ ...base, prodApproval: 'github_approval' })).github_prod_approval, true);
});

test('full_test_frequency defaults to nightly and accepts only its three choices', async () => {
  const { defaultSettings, parseSetting } = await import('./settings.js');
  assert.equal(defaultSettings().full_test_frequency, 'nightly');
  for (const v of ['every_deploy', 'every_feature_deploy', 'nightly']) assert.equal(parseSetting('full_test_frequency', v), v);
  assert.equal(parseSetting('full_test_frequency', 'hourly'), undefined);
  assert.equal(parseSetting('full_test_frequency', true), undefined);
});
