import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, resolveAll, canSet } from './settingslayers.js';

const q = () => undefined;

test('default, then org, project, task override in order', () => {
  assert.deepEqual(resolve('deadline_checks', {}, q), { value: 15, layer: 'default', locked: false });
  const l = { org: { deadline_checks: { value: 20 } }, project: { deadline_checks: { value: 30 } } };
  assert.deepEqual(resolve('deadline_checks', l, q), { value: 30, layer: 'project', locked: false });
  assert.equal(resolve('deadline_checks', { ...l, task: { deadline_checks: { value: 5 } } }, q).layer, 'task');
});

test('an org lock lets lower layers tighten, never loosen', () => {
  const org = { deadline_checks: { value: 20, locked: true } };
  assert.equal(resolve('deadline_checks', { org, project: { deadline_checks: { value: 10 } } }, q).value, 10);
  const loose = resolve('deadline_checks', { org, project: { deadline_checks: { value: 60 } } }, q);
  assert.deepEqual(loose, { value: 20, layer: 'org', locked: true });
  assert.equal(resolve('autopilot_enabled', { org: { autopilot_enabled: { value: false, locked: true } }, task: { autopilot_enabled: { value: true } } }, q).value, false);
  assert.equal(resolve('github_prod_approval', { org: { github_prod_approval: { value: true, locked: true } }, project: { github_prod_approval: { value: false } } }, q).value, true);
});

test('a key with no stricter direction is fixed by a lock; an unlocked org value is only a default', () => {
  const org = { notify_live: { value: true, locked: true } };
  assert.equal(resolve('notify_live', { org, project: { notify_live: { value: false } } }, q).value, true);
  assert.equal(resolve('notify_live', { org: { notify_live: { value: true } }, project: { notify_live: { value: false } } }, q).value, false);
});

test('invalid stored values are ignored and logged', () => {
  const logs: string[] = [];
  assert.equal(resolve('deadline_checks', { project: { deadline_checks: { value: -1 } } }, (m) => logs.push(m)).layer, 'default');
  assert.equal(logs.length, 1);
});

test('canSet refuses loosening and names the layer', () => {
  const layers = { org: { deadline_checks: { value: 20, locked: true } } };
  assert.equal(canSet('deadline_checks', 'project', 10, layers).ok, true);
  const r = canSet('deadline_checks', 'task', 30, layers);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /org/);
  assert.equal(canSet('deadline_checks', 'org', 30, layers).ok, true);
});

test('resolveAll reports where each value came from', () => {
  const { settings, layers } = resolveAll({ project: { deadline_preview: { value: 25 } } }, q);
  assert.equal(settings.deadline_preview, 25);
  assert.equal(layers.deadline_preview, 'project');
  assert.equal(layers.deadline_checks, 'default');
});
