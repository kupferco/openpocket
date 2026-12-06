import test from 'node:test';
import assert from 'node:assert/strict';
import { autopilotDecide, mayGoLive, LIMITS, type EngineTask, type EngineCounts, type EngineBudget } from './autopilotengine.js';
import { DEFAULT_AUTOPILOT, OWNER_AUTOPILOT } from './autopilot.js';

const task = (o: Partial<EngineTask> = {}): EngineTask => ({
  state: 'pr_open', runActive: false, archived: false, taskType: 'change', checks: 'passed', previewDeploy: 'success', conflicts: false,
  failure: null, manual: false, agentSteps: [], agentSafe: null, schemaWait: false, depBlock: null, followups: 0,
  kind: 'review', kindAlso: [], changeType: 'app', riskScore: 0.1, approved: false, ...o,
});
const fail = (o = {}) => ({ category: 'code' as const, step: 'typecheck', error: 'TS2322 bad', repeat: false, noChange: false, ...o });
const c0: EngineCounts = { sendBacks: 0, checkReruns: 0, previewReruns: 0, gaveUp: false };
const b0: EngineBudget = { projectToday: 0, totalToday: 0 };
const on = { ...DEFAULT_AUTOPILOT, enabled: true };

test('off does not approve, but still fixes its own failures (max 2 tries, then it is the owner\'s)', () => {
  assert.equal(autopilotDecide(DEFAULT_AUTOPILOT, task({ checks: 'passed' }), c0, b0).action, null);
  const t = task({ checks: 'failed', failure: fail() });
  assert.equal(autopilotDecide(DEFAULT_AUTOPILOT, t, c0, b0).action, 'send_back');
  assert.equal(autopilotDecide(DEFAULT_AUTOPILOT, t, { ...c0, sendBacks: 2 }, b0).action, 'give_up');
});

test('failing checks are sent back with the error, twice, then handed back', () => {
  const t = task({ checks: 'failed', failure: fail() });
  const v = autopilotDecide(on, t, c0, b0);
  assert.equal(v.action, 'send_back');
  assert.match(v.brief!, /TS2322/);
  assert.equal(autopilotDecide(on, t, { ...c0, sendBacks: 1 }, b0).action, 'send_back');
  const g = autopilotDecide(on, t, { ...c0, sendBacks: 2 }, b0);
  assert.equal(g.action, 'give_up');
  assert.match(g.why, /typecheck/);
});

test('a hiccup is re-run once before it is sent back', () => {
  const t = task({ checks: 'failed', failure: fail({ rerun: true }) });
  assert.equal(autopilotDecide(on, t, c0, b0).action, 'rerun_checks');
  assert.equal(autopilotDecide(on, t, { ...c0, checkReruns: 1 }, b0).action, 'send_back');
});

test('the same failure after a no-change send-back is handed back at once', () => {
  assert.equal(autopilotDecide(on, task({ checks: 'failed', failure: fail({ repeat: true }) }), { ...c0, sendBacks: 1 }, b0).action, 'give_up');
});

test('owner-only failures and conflicts are left alone', () => {
  assert.equal(autopilotDecide(on, task({ checks: 'failed', failure: fail({ category: 'owner' }) }), c0, b0).action, null);
  assert.equal(autopilotDecide(on, task({ checks: 'failed', failure: fail({ category: 'conflict' }) }), c0, b0).action, null);
});

test('daily caps stop it and hand back', () => {
  const t = task({ checks: 'failed', failure: fail() });
  assert.equal(autopilotDecide(on, t, c0, { projectToday: LIMITS.runsPerDayProject, totalToday: 0 }).action, 'give_up');
  assert.equal(autopilotDecide(on, t, c0, { projectToday: 0, totalToday: LIMITS.runsPerDayTotal }).action, 'give_up');
});

test('already handed back, running, archived: nothing more', () => {
  const t = task({ checks: 'failed', failure: fail() });
  assert.equal(autopilotDecide(on, t, { ...c0, gaveUp: true }, b0).action, null);
  assert.equal(autopilotDecide(on, { ...t, runActive: true }, c0, b0).action, null);
  assert.equal(autopilotDecide(on, { ...t, archived: true }, c0, b0).action, null);
});

test('a cancelled preview is re-run once, then handed back', () => {
  const t = task({ previewDeploy: 'cancelled' });
  assert.equal(autopilotDecide(on, t, c0, b0).action, 'rerun_preview');
  assert.equal(autopilotDecide(on, t, { ...c0, previewReruns: 1 }, b0).action, 'give_up');
});

test('approves low-risk review work within the settings, once', () => {
  assert.equal(autopilotDecide(on, task(), c0, b0).action, 'approve');
  assert.equal(autopilotDecide(on, task({ approved: true }), c0, b0).action, null);
});

test('visual, risky, unsafe or step-listing changes still come to the owner', () => {
  assert.equal(autopilotDecide(on, task({ kind: 'preview' }), c0, b0).action, null);
  assert.equal(autopilotDecide(on, task({ riskScore: 0.9 }), c0, b0).action, null);
  assert.equal(autopilotDecide(on, task({ agentSafe: 'Not safe to merge yet.' }), c0, b0).action, null);
  assert.equal(autopilotDecide(on, task({ agentSteps: ['run `x`'] }), c0, b0).action, null);
  assert.equal(autopilotDecide(on, task({ manual: true }), c0, b0).action, null);
});

test("owner's settings approve database work but never visual", () => {
  assert.equal(autopilotDecide(OWNER_AUTOPILOT, task({ kind: 'database', riskScore: 0.8 }), c0, b0).action, 'approve');
  assert.equal(autopilotDecide(OWNER_AUTOPILOT, task({ kind: 'preview' }), c0, b0).action, null);
});

test('goes live by itself only with the setting and low-risk kinds', () => {
  assert.equal(mayGoLive(OWNER_AUTOPILOT, { kind: 'review', kindAlso: [], changeType: 'app' }), true);
  assert.equal(mayGoLive(OWNER_AUTOPILOT, { kind: 'database', kindAlso: [], changeType: 'database' }), false);
  assert.equal(mayGoLive(on, { kind: 'review', kindAlso: [], changeType: 'app' }), false);
});

import { KIND_RULES, kindsWhere } from './taskrules.js';
import { AUTOPILOT_EVENT } from './autopilotengine.js';
import { checkMove } from './lifecycle.js';
import { GATES } from './gates.js';
test('autopilot kinds are data in taskrules.ts and the gates read them', () => {
  assert.deepEqual(GATES.autoDeployKinds, kindsWhere('autoDeploy'));
  assert.equal(KIND_RULES.database.goLive, false);
  const on = { ...DEFAULT_AUTOPILOT, goLive: true };
  assert.equal(mayGoLive(on, { kind: 'review', kindAlso: [], changeType: null }), true);
  assert.equal(mayGoLive(on, { kind: 'preview', kindAlso: [], changeType: 'repo' }), true);
  assert.equal(mayGoLive(on, { kind: 'preview', kindAlso: [], changeType: 'app' }), false);
  assert.equal(mayGoLive(on, { kind: 'review', kindAlso: ['workflow'], changeType: null }), false);
  assert.equal(mayGoLive({ ...on, goLive: false }, { kind: 'review', kindAlso: [], changeType: null }), false);
});
test('autopilot going live is the owner event, judged by the table', () => {
  assert.equal(checkMove('change', 'pr_open', 'prod_queued', AUTOPILOT_EVENT).ok, true);
  assert.equal(checkMove('change', 'closed', 'prod_queued', AUTOPILOT_EVENT).ok, false);
});

test('OP #728: a missing or older-commit preview rebuilds itself once, then hands back', () => {
  const t = task({ previewStale: true });
  assert.equal(autopilotDecide(DEFAULT_AUTOPILOT, t, c0, b0).action, 'rerun_preview');
  assert.equal(autopilotDecide(DEFAULT_AUTOPILOT, t, { ...c0, previewReruns: 1 }, b0).action, 'give_up');
  assert.equal(autopilotDecide(DEFAULT_AUTOPILOT, { ...t, previewDeploy: 'running' }, c0, b0).action, null);
  assert.equal(autopilotDecide(DEFAULT_AUTOPILOT, { ...t, conflicts: true }, c0, b0).action, null);
});
