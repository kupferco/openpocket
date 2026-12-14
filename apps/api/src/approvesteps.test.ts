import test from 'node:test';
import assert from 'node:assert/strict';
import { approveSteps, type ApproveStepsFacts } from './approvesteps.js';

const base: ApproveStepsFacts = { state: 'open', prodState: null, requested: false, boxKind: null, checks: null, runUrl: null, prUrl: 'https://gh/pr/1' };
const states = (f: Partial<ApproveStepsFacts>) => approveSteps({ ...base, ...f }).steps.map((s) => s.state);

test('before approval nothing has happened and nothing links', () => {
  const r = approveSteps(base);
  assert.deepEqual(r.steps.map((s) => s.state), ['not_started', 'not_started', 'not_started']);
  assert.ok(r.steps.every((s) => s.url === null));
  assert.match(r.intro, /None of these steps has happened yet/);
});
test('approved, nothing reported yet: main is being merged', () => {
  assert.deepEqual(states({ requested: true }), ['running', 'not_started', 'not_started']);
});
test('checks running, passed on a stale read still counts as running, failed shows failed', () => {
  const run = approveSteps({ ...base, requested: true, prodState: 'checking', boxKind: 'checking', checks: { state: 'running', url: 'https://gh/run/9' }, runUrl: 'https://gh/run/9' });
  assert.deepEqual(run.steps.map((s) => s.state), ['done', 'running', 'not_started']);
  assert.equal(run.steps[0]!.url, 'https://gh/pr/1'); assert.equal(run.steps[1]!.url, 'https://gh/run/9');
  assert.deepEqual(states({ requested: true, prodState: 'checking', checks: { state: 'failed', url: null } }), ['done', 'failed', 'not_started']);
});
test('waiting its turn starts nothing', () => {
  assert.deepEqual(states({ requested: true, boxKind: 'waiting' }), ['not_started', 'not_started', 'not_started']);
});
test('going out, deploy failed, live', () => {
  assert.deepEqual(states({ state: 'going_out', prodState: 'deploying', requested: true, runUrl: 'u' }), ['done', 'done', 'running']);
  assert.deepEqual(states({ state: 'open', prodState: 'failed', boxKind: 'failed', requested: true }), ['done', 'done', 'failed']);
  assert.deepEqual(states({ state: 'live' }), ['done', 'done', 'done']);
});
