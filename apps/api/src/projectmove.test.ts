import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPreviousRepo, historyLine, moveBlockers, parseRepoRef, sameRepo, taskBlocker } from './projectmove.js';
import { moveProject, type MoveDeps } from './projectmovewire.js';
import type { Project } from './repos/projects.js';

test('parseRepoRef takes owner/name and urls, refuses the rest', () => {
  assert.deepEqual(parseRepoRef('acme/shop'), { owner: 'acme', name: 'shop' });
  assert.deepEqual(parseRepoRef('https://github.com/acme/shop.git'), { owner: 'acme', name: 'shop' });
  for (const bad of ['', 'openpocket', 'a/b/c', 'a b/c']) assert.throws(() => parseRepoRef(bad), /owner\/name/);
  assert.ok(sameRepo({ owner: 'A', name: 'b' }, { owner: 'a', name: 'B' }));
});

test('previous repos keep the old repo once and never the new one', () => {
  assert.deepEqual(addPreviousRepo([], { owner: 'a', name: 'old' }, { owner: 'a', name: 'new' }), ['a/old']);
  assert.deepEqual(addPreviousRepo(['a/old', 'a/new'], { owner: 'a', name: 'old' }, { owner: 'a', name: 'new' }), ['a/old']);
  assert.deepEqual(addPreviousRepo(['a/first'], { owner: 'a', name: 'old' }, { owner: 'a', name: 'new' }), ['a/first', 'a/old']);
});

test('in-flight tasks block the move, idle and Live ones do not', () => {
  for (const state of ['working', 'queued', 'awaiting', 'awaiting_push', 'prod_queued', 'on_staging']) assert.ok(taskBlocker({ id: 1, state }), state);
  assert.ok(taskBlocker({ id: 1, state: 'merged', prodState: 'deploying' }));
  assert.ok(taskBlocker({ id: 1, state: 'pr_open', runActive: true }));
  for (const state of ['backlog', 'pr_open', 'preview_ready', 'closed', 'failed', 'no_changes', 'stopped']) assert.equal(taskBlocker({ id: 1, state }), null, state);
  assert.equal(taskBlocker({ id: 1, state: 'merged', prodState: 'live' }), null);
  assert.deepEqual(moveBlockers([{ id: 9, number: 12, state: 'working' }, { id: 2, state: 'closed' }]), ['OP-12 is running']);
});

const project = { id: 5, name: 'Shop', repoOwner: 'acme', repoName: 'old-shop', previousRepos: [], extraSecrets: ['X'], webhookId: 1 } as unknown as Project;

function deps(over: Partial<MoveDeps> = {}) {
  const calls: string[] = [];
  const d: MoveDeps = {
    tasks: async () => [],
    repoInfo: async () => ({ defaultBranch: 'main' }),
    existing: async () => null,
    onboard: async (r) => { calls.push(`onboard ${r.owner}/${r.name}`); return { defaultBranch: 'main', steps: ['Wrote the workflow'], dropped: [], contract: { prodWorkflow: 'deploy.yml', prodJob: 'deploy', stagingWorkflow: null, stagingJob: null }, workflowNames: ['deploy.yml'], webhookId: 7 }; },
    update: async (_id, patch) => { calls.push(`update ${patch.repoOwner}/${patch.repoName} prev=${(patch.previousRepos ?? []).join(',')}`); return { ...project, repoOwner: patch.repoOwner!, repoName: patch.repoName!, previousRepos: patch.previousRepos! } as Project; },
    store: async () => { calls.push('store'); },
    contract: async () => [],
    removeOldHook: async () => null,
    record: async (_p, line) => { calls.push(`record ${line}`); },
    ...over,
  };
  return { d, calls };
}

test('moveProject needs the confirmation and changes nothing without it', async () => {
  const { d, calls } = deps();
  await assert.rejects(moveProject(project, 'acme/shop', { confirm: false, who: 'Dan' }, d), /confirm/);
  assert.deepEqual(calls, []);
});

test('moveProject refuses while a task is in flight, a repeat of the same repo, or a repo that is already a project', async () => {
  let r = deps({ tasks: async () => [{ id: 1, number: 3, state: 'working' }] });
  await assert.rejects(moveProject(project, 'acme/shop', { confirm: true, who: 'Dan' }, r.d), /OP-3 is running/);
  assert.deepEqual(r.calls, []);
  r = deps();
  await assert.rejects(moveProject(project, 'Acme/Old-Shop', { confirm: true, who: 'Dan' }, r.d), /already uses/);
  r = deps({ existing: async () => ({ name: 'Other' } as Project) });
  await assert.rejects(moveProject(project, 'acme/shop', { confirm: true, who: 'Dan' }, r.d), /already the project Other/);
  r = deps({ repoInfo: async () => null });
  await assert.rejects(moveProject(project, 'acme/shop', { confirm: true, who: 'Dan' }, r.d), /can't see/);
  assert.deepEqual(r.calls, []);
});

test('moveProject re-syncs first, then repoints, stores the contract and writes the History line', async () => {
  const { d, calls } = deps();
  const r = await moveProject(project, 'https://github.com/acme/shop', { confirm: true, who: 'Dan' }, d);
  assert.deepEqual(calls.map((c) => c.split(' ').slice(0, 2).join(' ')), ['onboard acme/shop', 'update acme/shop', 'store', 'record Dan']);
  assert.ok(calls[1]!.endsWith('prev=acme/old-shop'));
  assert.equal(r.project.repoName, 'shop');
  assert.match(r.text, /contract check passes/);
  assert.equal(calls[3], `record ${historyLine('Dan', { owner: 'acme', name: 'old-shop' }, { owner: 'acme', name: 'shop' })}`);
});

test('a failed re-sync leaves the project where it was; a leftover webhook and contract issues are checklist lines', async () => {
  let r = deps({ onboard: async () => { throw new Error('no access'); } });
  await assert.rejects(moveProject(project, 'acme/shop', { confirm: true, who: 'Dan' }, r.d), /no access/);
  assert.ok(!r.calls.some((c) => c.startsWith('update')));
  r = deps({ removeOldHook: async () => 'Checklist: remove the webhook', contract: async () => [{ text: 'No webhook.', fix: 'Re-sync.' }] });
  const out = await moveProject(project, 'acme/shop', { confirm: true, who: 'Dan' }, r.d);
  assert.ok(out.steps.includes('Checklist: remove the webhook'));
  assert.ok(out.steps.some((s) => s.startsWith('Checklist: No webhook.')));
});
