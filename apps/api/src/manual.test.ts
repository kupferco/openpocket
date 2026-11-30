import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGuide, buildManual, buildPrompt, parseMarker, MANUAL_RULES } from './manual.js';
import { taskStatus, spoken, isArchived, type StatusInput } from './status.js';
import { claudeBlock } from './onboard.js';

const base: StatusInput = {
  state: 'merged', runActive: false, lastNote: null, summary: null, followups: 0,
  previewUrl: null, checks: null, checksDetail: null, conflicts: false,
};
const task = { id: 15, title: 'Evidence uploads', branch: 'feat/evidence', prUrl: 'https://github.com/o/demo-ledger/pull/9', projectName: 'Demo Ledger', repo: 'o/demo-ledger' };

test('a task with a manual step is its own stage, not Failed, and never says send it back', () => {
  const s = taskStatus({ ...base, manual: 'The deploy account lacks storage.buckets.create' });
  assert.equal(s.key, 'manual');
  assert.equal(s.label, 'Do it');
  assert.equal(s.stage, 'Needs you');
  assert.equal(s.next, 'do it, then tap Done');
  assert.match(s.waiting ?? '', /^Do it: /);
  assert.ok(!/send it back/.test(s.next));
  assert.ok(!/send it back/.test(spoken(s)));
});

test('the manual stage wins over Live and failed, and is never archived', () => {
  assert.equal(taskStatus({ ...base, state: 'failed', lastNote: 'x', manual: 'r' }).key, 'manual');
  const s = taskStatus({ ...base, manual: 'r' });
  assert.equal(isArchived(s, '2020-01-01T00:00:00Z'), false);
});

test('transitions: without a manual step the normal stages come back', () => {
  assert.equal(taskStatus({ ...base, prodState: 'live', manual: null }).key, 'live');
  assert.equal(taskStatus({ ...base, state: 'on_staging', manual: undefined }).key, 'staging');
});

test('parseMarker reads JSON, plain text, and the last marker; ignores logs without one', () => {
  const log = 'building\n::openpocket-manual::first\nERROR\n::openpocket-manual::{"reason":"No storage.buckets.create","action":"Grant the role","commands":["npm run setup:evidence"," "],"verify":"Deploy is green"}\n';
  assert.deepEqual(parseMarker(log), { reason: 'No storage.buckets.create', action: 'Grant the role', commands: ['npm run setup:evidence'], verify: 'Deploy is green' });
  assert.deepEqual(parseMarker('x\n##[error]::openpocket-manual:: needs an owner'), { reason: 'needs an owner' });
  assert.deepEqual(parseMarker('::openpocket-manual::{not json'), { reason: '{not json' });
  assert.equal(parseMarker('just a failure\nPermission denied'), null);
  assert.equal(parseMarker('::openpocket-manual::   '), null);
});

test('buildManual fills gaps and keeps the log tail', () => {
  const log = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
  const m = buildManual({ reason: 'Permission denied' }, { env: 'prod', runUrl: 'https://r/1', log, at: 'now' });
  assert.equal(m.action, 'Permission denied');
  assert.deepEqual(m.commands, []);
  assert.equal(m.excerpt.split('\n').length, 15);
  assert.ok(m.excerpt.endsWith('line 39'));
});

test('the prompt is self-contained: repo, branch, PR, why, log, action, commands, check, re-run', () => {
  const m = buildManual(
    { reason: 'storage.buckets.create denied', action: 'Run the setup once as owner of example-project-123', commands: ['npm run setup:evidence'], verify: 'The bucket exists' },
    { env: 'prod', runUrl: 'https://github.com/o/demo-ledger/actions/runs/1', log: 'ERROR: 403 storage.buckets.create' },
  );
  const p = buildPrompt(task, m);
  for (const want of ['o/demo-ledger', 'feat/evidence', 'pull/9', 'storage.buckets.create denied', 'ERROR: 403', 'example-project-123', 'npm run setup:evidence', 'The bucket exists', 'runs/1', 'production', 'gh workflow run deploy.yml --ref main']) {
    assert.ok(p.includes(want), `missing ${want}`);
  }
});

test('the prompt copes with no commands, no PR and staging', () => {
  const p = buildPrompt({ ...task, prUrl: null }, buildManual({ reason: 'Secret missing' }, { env: 'staging', runUrl: 'https://r/2' }));
  assert.match(p, /Pull request: none/);
  assert.match(p, /No commands were given/);
  assert.match(p, /--ref staging/);
});

test('apps get the rule in their CLAUDE.md block', () => {
  assert.ok(claudeBlock('Owner', 'acme/pocket').includes(MANUAL_RULES));
  assert.ok(MANUAL_RULES.includes('::openpocket-manual::'));
});

test('the guide has workspace, branch, prerequisites and prompt, in that order of importance', () => {
  const m = buildManual(
    { reason: 'storage.buckets.create denied on project example-project-123', action: 'Run setup once as owner', commands: ['npm run setup:evidence'] },
    { env: 'prod', runUrl: 'https://r/1' },
  );
  const g = buildGuide(task, m);
  assert.equal(g.workspace.text, 'Open your demo-ledger workspace (o/demo-ledger) in VS Code.');
  assert.equal(g.workspace.repo, 'o/demo-ledger');
  assert.deepEqual(g.branch.commands, ['git fetch', 'git checkout feat/evidence', 'git pull', 'npm install']);
  assert.match(g.branch.text, /not main/);
  assert.deepEqual(g.prerequisites.items, ['gcloud auth login', 'gcloud config set project example-project-123']);
  assert.match(g.prompt, /^I need your help/);
  assert.match(g.prompt, /git checkout feat\/evidence/);
  assert.match(g.prompt, /- gcloud auth login/);
  assert.equal(g.verify, 'the step that failed succeeds when run again.');
});

test('prerequisites: given ones win, none for non-cloud steps, placeholder when the project is unknown', () => {
  const ctx = { env: 'staging' as const, runUrl: 'https://r/3' };
  const given = buildGuide(task, buildManual({ reason: 'IAM missing', prerequisites: ['aws sso login'] }, ctx));
  assert.deepEqual(given.prerequisites.items, ['aws sso login']);
  const none = buildGuide(task, buildManual({ reason: 'The API key secret is missing' }, ctx));
  assert.deepEqual(none.prerequisites.items, []);
  assert.match(none.prerequisites.text, /Nothing to set up/);
  const unknown = buildGuide(task, buildManual({ reason: 'gcloud says permission denied' }, ctx));
  assert.match(unknown.prerequisites.items[1]!, /<the GCP project id>/);
});

test('parseMarker keeps prerequisites', () => {
  assert.deepEqual(parseMarker('::openpocket-manual::{"reason":"r","prerequisites":["gcloud auth login"]}')?.prerequisites, ['gcloud auth login']);
});

test('the CLAUDE.md rule asks for a full request, never a vague one', () => {
  assert.match(MANUAL_RULES, /workspace to open, the branch to be on, the prerequisites/);
});

test('the guide has a one-line summary and the prompt holds everything Details has', () => {
  const m = buildManual({ reason: 'denied', action: 'Grant the deploy account read access to the bucket. Then wait.', commands: ['gcloud x'], verify: 'bucket listed', prerequisites: ['gcloud auth login'] }, { env: 'prod', runUrl: 'https://r/1' });
  const g = buildGuide(task, m);
  assert.equal(g.summary, 'Grant the deploy account read access to the bucket.');
  for (const want of [g.workspace.repo, g.branch.name, 'gcloud auth login', 'gcloud x', 'bucket listed']) assert.ok(g.prompt.includes(want), `missing ${want}`);
});

import { parseAgentManual, detectMissingSecrets, buildAgentManual, groupBlockers } from './manual.js';

test('agent-declared manual steps and secrets are parsed from the final answer', () => {
  const a = parseAgentManual('Done.\nOpenPocket-Secret: FIREBASE_SERVICE_ACCOUNT\nOpenPocket-Manual: Run `gh secret set FIREBASE_SERVICE_ACCOUNT -R o/blah`\n');
  assert.deepEqual(a?.secrets, ['FIREBASE_SERVICE_ACCOUNT']);
  assert.equal(a?.steps.length, 1);
  assert.match(a!.reason, /FIREBASE_SERVICE_ACCOUNT/);
  assert.equal(parseAgentManual('Nothing special.'), null);
});

test('a missing secret is found in a workflow log', () => {
  assert.deepEqual(detectMissingSecrets('Error: Input required and not supplied: FIREBASE_SERVICE_ACCOUNT'), ['FIREBASE_SERVICE_ACCOUNT']);
  assert.deepEqual(detectMissingSecrets('Warning: Context access might be invalid: PREVIEW_TOKEN'), ['PREVIEW_TOKEN']);
  assert.deepEqual(detectMissingSecrets('secrets.NEON_API_KEY is empty, skipping'), ['NEON_API_KEY']);
  assert.deepEqual(detectMissingSecrets('Error: GITHUB_TOKEN is not set'), []);
  assert.deepEqual(detectMissingSecrets('tests failed: 3 errors'), []);
});

test('the agent manual item names the secret and repo, and has the steps', () => {
  const m = buildAgentManual({ secrets: ['FIREBASE_SERVICE_ACCOUNT'], repo: 'o/blah' });
  assert.equal(m.env, 'agent');
  assert.match(m.steps![0]!, /FIREBASE_SERVICE_ACCOUNT in o\/blah/);
  assert.equal(taskStatus({ ...base, state: 'pr_open', manual: m.reason }).key, 'manual');
});

test('tasks waiting on the same secret are shown once, with the blocked previews', () => {
  const m = { secrets: ['FIREBASE_SERVICE_ACCOUNT'] };
  const out = groupBlockers([
    { id: 135, project: 'OpenBlah', projectId: 1, manual: m },
    { id: 288, project: 'OpenBlah', projectId: 1, manual: null, blocked: true },
    { id: 7, project: 'Other', projectId: 2, manual: null, blocked: true },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.text, 'OpenBlah previews blocked: add FIREBASE_SERVICE_ACCOUNT, affects 135, 288');
});

import { stuckAfterDone, DONE_BRIEF, RERUN_BRIEF } from './manual.js';

const owner = { category: 'owner' };
const stuck = { state: 'failed', manual: null, failure: owner };

test('stuckAfterDone: picks up a task whose Done cleared the step but not the owner failure', () => {
  assert.equal(stuckAfterDone(stuck, [{ brief: `${DONE_BRIEF}: Missing secret: NPM_TOKEN.` }]), true);
});

test('stuckAfterDone: only once, and never without a Done or with a manual step still open', () => {
  const done = { brief: `${DONE_BRIEF}: x` };
  assert.equal(stuckAfterDone(stuck, [done, { brief: `${RERUN_BRIEF} (automatic): ok` }]), false);
  assert.equal(stuckAfterDone(stuck, [{ brief: 'Start' }]), false);
  assert.equal(stuckAfterDone({ ...stuck, manual: {} }, [done]), false);
  assert.equal(stuckAfterDone({ ...stuck, failure: { category: 'code' } }, [done]), false);
  assert.equal(stuckAfterDone({ ...stuck, state: 'closed' }, [done]), false);
});
