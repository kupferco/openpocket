// Golden tests (OP #366 T1): they pin what the task rules do TODAY, so the later steps (T2 facts, T3 words,
// T4 to T7) change behaviour on purpose and the diff shows exactly where. A case marked KNOWN BUG documents
// behaviour the owner decided against (plan "Owner decisions after reviewing the rules"); when the rule is
// fixed the case flips and its title loses the mark.
import test from 'node:test';
import assert from 'node:assert/strict';
import { needsGroup, type NeedsInput } from './taskrules.js';
import { boardGroup, type TaskStatus } from './status.js';
import { kindAction, type Kind } from './kind.js';
import { autoDeployVerdict, flagsUnsafe, type AutoDeployInput } from './autodeploy.js';

// --- needsGroup ---------------------------------------------------------------------------------------------
const n = (o: Partial<NeedsInput> = {}): NeedsInput => ({ kind: 'preview', statusKey: 'ready', previewUrl: 'https://p', changeType: 'app', ...o });

const needsCases: [string, Partial<NeedsInput>, string][] = [
  ['app change with preview', {}, 'preview'],
  ['app change, needsPreview true', { needsPreview: true }, 'preview'],
  ['app change, preview not built (backend)', { needsPreview: false }, 'review'],
  ['app change, no preview url yet', { previewUrl: null }, 'review'],
  ['docs only', { kind: 'review', changeType: 'repo', previewUrl: null }, 'review'],
  ['docs only with a stray preview url', { kind: 'review', changeType: 'repo' }, 'review'],
  ['review kind with a 3D model', { kind: 'review', previewUrl: null, models: [{}] }, 'preview'],
  ['app change with a 3D model and no url', { previewUrl: null, models: [{}] }, 'preview'],
  ['planning, plan status', { kind: 'planning', statusKey: 'plan' }, 'answer'],
  ['planning kind, other status', { kind: 'planning', statusKey: 'ready' }, 'answer'],
  ['plan status on a preview kind', { statusKey: 'plan' }, 'answer'],
  ['planning plus workflow', { kind: 'planning', kindAlso: ['workflow'] }, 'answer'],
  ['planning plus preview', { kind: 'planning', statusKey: 'plan', kindAlso: ['preview'] }, 'answer'],
  ['planning with manual steps', { kind: 'planning', statusKey: 'plan', agentSteps: ['x'] }, 'computer'],
  ['database kind, nothing visual', { kind: 'database', changeType: 'database' }, 'review'],
  ['database in also, app visible', { kindAlso: ['database'] }, 'preview'],
  ['database-only with a preview url: no preview on the card', { kind: 'database', changeType: 'database', previewUrl: 'https://p' }, 'review'],
  ['schema wait on a preview task', { schemaWait: 'prod' }, 'preview'],
  ['database and workflow', { kind: 'workflow', kindAlso: ['database'] }, 'review'],
  ['database with manual step', { kind: 'database', agentSteps: ['x'] }, 'computer'],
  ['workflow kind', { kind: 'workflow', changeType: 'pipeline' }, 'review'],
  ['workflow in also, app visible', { kindAlso: ['workflow'] }, 'preview'],
  ['workflow with manual step', { kind: 'workflow', agentSteps: ['x'] }, 'computer'],
  ['manual status', { statusKey: 'manual' }, 'computer'],
  ['manual object', { manual: { steps: ['x'] } }, 'computer'],
  ['agent steps', { agentSteps: ['run `x`'] }, 'computer'],
  ['empty agent steps', { agentSteps: [] }, 'preview'],
  ['review kind with review also', { kind: 'review', kindAlso: ['review'], previewUrl: null }, 'review'],
  ['unknown kind, no preview', { kind: null, previewUrl: null }, 'review'],
  ['unknown kind with models', { kind: null, models: [{}] }, 'preview'],
  ['preview kind, pipeline change type', { changeType: 'pipeline' }, 'review'],
];
for (const [name, over, want] of needsCases) test(`needsGroup: ${name} -> ${want}`, () => assert.equal(needsGroup(n(over)), want));

// Fixed in T3 (plan 1e.2): the visual part decides Preview, the database part is a chip.
test('needsGroup: a database change that also changes the app is Preview', () => {
  assert.equal(needsGroup(n({ kind: 'database', kindAlso: ['preview'], changeType: 'database', previewUrl: 'https://p' })), 'preview');
});
// Fixed in T3 (plan 1e.3): models decide Preview even on a workflow task.
test('needsGroup: 3D models on a workflow task are Preview', () => {
  assert.equal(needsGroup(n({ kind: 'workflow', changeType: 'pipeline', models: [{}] })), 'preview');
});
// KNOWN BUG (plan 1e.4): any manual step, blocking or not, is Do on the computer.
test('needsGroup KNOWN BUG: a non-blocking step still sends a preview task to Do on the computer', () => {
  assert.equal(needsGroup(n({ agentSteps: ['try it on your phone'] })), 'computer');
});

// --- boardGroup ---------------------------------------------------------------------------------------------
const st = (key: string, waiting: string | null = null): TaskStatus => ({ key, waiting } as unknown as TaskStatus);
const boardCases: [string, string, string | null, string][] = [
  ['closed', 'closed', null, 'Closed'], ['done', 'done', null, 'Closed'],
  ['awaiting', 'awaiting', null, 'Awaiting'], ['not started', 'backlog', null, 'Needs action'], ['paused', 'paused', null, 'Paused'],
  ['working, nothing waited on', 'working', null, 'In progress'], ['working, waiting for owner', 'working', 'Answer', 'Needs action'],
  ['live', 'live', null, 'Live'], ['live, something waiting', 'live', 'Approve', 'Needs action'],
  ['staging', 'staging', null, 'Live'], ['staging, waiting', 'staging', 'Try it', 'Needs action'],
  ['queued for prod', 'queued_prod', null, 'Going live'], ['queued for prod, approval', 'queued_prod', 'Approve', 'Needs action'],
  ['deploying', 'deploying', null, 'Going live'], ['deploying, github approval', 'deploying', 'GitHub approval', 'Needs action'],
  ['ready', 'ready', 'Approve', 'Needs action'], ['no preview yet', 'nopreview', 'Review', 'Needs action'],
  ['manual', 'manual', 'Do it', 'Needs action'], ['fixing', 'fixing', 'Send back', 'Needs action'],
  ['plan', 'plan', 'Answer', 'Needs action'], ['failed', 'failed', null, 'Needs action'],
  ['an unknown key needs the owner', 'whatever', null, 'Needs action'],
];
for (const [name, key, waiting, want] of boardCases) test(`boardGroup: ${name} -> ${want}`, () => assert.equal(boardGroup(st(key, waiting)), want));

// --- kindAction ---------------------------------------------------------------------------------------------
const actionCases: [Kind | null, string][] = [
  ['database', 'Read what changes in the database, then approve it.'],
  ['workflow', 'Read the changes to how deploys run, then approve.'],
  ['review', 'Read the changes, then approve.'],
  ['planning', 'Answer the open questions.'],
  ['preview', 'FALLBACK'], [null, 'FALLBACK'],
];
for (const [k, want] of actionCases) test(`kindAction: ${k} -> ${want}`, () => assert.equal(kindAction(k, 'FALLBACK'), want));

// --- autoDeployVerdict --------------------------------------------------------------------------------------
const a = (o: Partial<AutoDeployInput> = {}): AutoDeployInput => ({
  autoDeploy: true, taskType: 'change', kind: 'preview', kindAlso: [], state: 'pr_open', runActive: false, checks: 'passed', previewDeploy: 'ready',
  conflicts: false, schemaWait: false, manual: false, agentSteps: [], agentSafe: null, resumeDeploy: false, ...o,
});
test('autoDeployVerdict: a clean task goes', () => assert.deepEqual(autoDeployVerdict(a()), { go: true }));
test('autoDeployVerdict: preview_ready state goes', () => assert.deepEqual(autoDeployVerdict(a({ state: 'preview_ready' })), { go: true }));
test('autoDeployVerdict: review kind goes', () => assert.deepEqual(autoDeployVerdict(a({ kind: 'review' })), { go: true }));
const silent: [string, Partial<AutoDeployInput>][] = [
  ['setting off', { autoDeploy: false }], ['autopilot on', { autopilotOn: true }], ['planning type', { taskType: 'planning' }],
  ['resume deploy', { resumeDeploy: true }], ['state working', { state: 'working' }], ['run active', { runActive: true }],
  ['checks running', { checks: 'running' }], ['checks not reported', { checks: null }], ['preview deploying', { previewDeploy: 'running' }], ['schema wait', { schemaWait: true }],
];
for (const [name, over] of silent) test(`autoDeployVerdict: ${name} -> no, nothing to say`, () => assert.deepEqual(autoDeployVerdict(a(over)), { go: false, why: null }));
const why: [string, Partial<AutoDeployInput>, RegExp][] = [
  ['database kind', { kind: 'database' }, /database/], ['workflow kind', { kind: 'workflow' }, /workflow/], ['database in also', { kindAlso: ['database'] }, /database/],
  ['unknown kind', { kind: null }, /not known/], ['checks failed', { checks: 'failed' }, /failing/], ['conflicts', { conflicts: true }, /conflicts/],
  ['manual flag', { manual: true }, /steps for you/], ['agent steps', { agentSteps: ['x'] }, /steps for you/], ['unsafe line', { agentSafe: 'Not safe to merge.' }, /not safe/],
];
for (const [name, over, re] of why) test(`autoDeployVerdict: ${name} -> no, says why`, () => {
  const v = autoDeployVerdict(a(over));
  assert.equal(v.go, false);
  assert.match((v as { why: string }).why, re);
});
// KNOWN BUG (plan 1e.4): a step that does not block the merge (trying it on a device) still stops auto-deploy.
test('autoDeployVerdict KNOWN BUG: any agent step blocks, even one that is only a to-do', () => {
  assert.deepEqual(autoDeployVerdict(a({ agentSteps: ['try it on your phone'] })), { go: false, why: 'the task lists steps for you to do' });
});
test('flagsUnsafe: reads the session line', () => {
  for (const s of ['Not safe to merge', "isn't safe", 'do not merge', 'hold off', 'unsafe']) assert.equal(flagsUnsafe(s), true, s);
  for (const s of ['Safe to merge.', 'Docs only, safe to merge.', null]) assert.equal(flagsUnsafe(s), false, String(s));
});
