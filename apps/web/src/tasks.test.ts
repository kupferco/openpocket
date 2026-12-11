import test from 'node:test';
import { forgetRefs, rememberRef } from '../../api/src/taskref.ts';
import assert from 'node:assert/strict';
import { ACTION_LABEL, actionsFor, matchesView, taskKind, kindText, matchesKind, linkLabel, scheduleLine, chainText, viewLabel, phaseLabel, kindLabel, taskOpenPlace } from './tasks.ts';
import type { Task } from './api.ts';

const task = (key: string, over: Partial<Task> = {}): Task => ({
  id: 1, projectId: 1, projectName: 'P', title: 'T', branch: 'feat/t', state: key === 'paused' ? 'stopped' : 'working',
  runActive: false, runUrl: null, summary: null, prUrl: 'https://github.com/o/r/pull/1', previewUrl: null,
  updatedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
  status: { key, label: key, reason: null, next: '', stage: 'Paused', waiting: null, link: null, activity: null },
  ...over,
} as unknown as Task);

test('a paused task shows under Paused, even a month later, and nowhere else', () => {
  const t = task('paused');
  assert.equal(matchesView(t, 'paused'), true);
  assert.equal(matchesView(t, 'working'), false);
  assert.equal(matchesView(t, 'waiting'), false);
  assert.equal(matchesView(t, 'stale'), false);
});

test('a paused task offers Continue, Close and Archive; continuing it puts it back in Coding', () => {
  assert.deepEqual(actionsFor(task('paused')), ['continue', 'close', 'run_after', 'archive']);
  // After continue_task the task is working again: it moves to In progress.
  const resumed = task('working', { runActive: true, updatedAt: new Date().toISOString() });
  assert.equal(matchesView(resumed, 'coding'), true);
  assert.equal(matchesView(resumed, 'paused'), false);
});

test('the nine board columns are in order, with Live outside the board and no Backlog; Next step is never blank', async () => {
  const { VIEWS, nextHint } = await import('./tasks');
  assert.deepEqual(VIEWS.map((v) => v.label), ['Needs action', 'In feature', 'Coding', 'Checking', 'Previewing', 'To staging', 'Going live', 'Awaiting', 'Paused', 'Live']);
  const { BOARD_STAGES } = await import('./tasks');
  assert.deepEqual(BOARD_STAGES.map((v) => v.label), ['Needs action', 'In feature', 'Coding', 'Checking', 'Previewing', 'To staging', 'Going live', 'Awaiting', 'Paused']);
  assert.equal(nextHint({ status: { key: 'backlog' } } as never), 'Start when ready');
});

test('agent work and deploying are separate tabs; a deploy waiting for approval stays in Needs action', () => {
  const working = task('working', { runActive: true, updatedAt: new Date().toISOString() });
  const queued = task('queued_prod', { updatedAt: new Date().toISOString() });
  const deploying = task('deploying', { updatedAt: new Date().toISOString() });
  const approval = task('deploying', { updatedAt: new Date().toISOString(), status: { key: 'deploying', waiting: 'Waiting for GitHub approval' } as never });
  assert.equal(matchesView(working, 'coding'), true);
  assert.equal(matchesView(working, 'deploying'), false);
  for (const t of [queued, deploying]) {
    assert.equal(matchesView(t, 'deploying'), true);
    assert.equal(matchesView(t, 'coding'), false);
    assert.equal(matchesView(t, 'waiting'), false);
  }
  assert.equal(matchesView(approval, 'waiting'), true);
  assert.equal(matchesView(approval, 'deploying'), false);
  assert.equal(matchesView(approval, 'coding'), false);
});

test('Approve database change shows only while a change is waiting', () => {
  const waiting = task('deploying', { state: 'merged', schemaWait: 'prod' });
  assert.equal(actionsFor(waiting)[0], 'approve_schema');
  const staging = task('staging', { state: 'on_staging', schemaWait: 'staging' });
  assert.equal(actionsFor(staging)[0], 'approve_schema');
  // Not waiting: no button, and nothing else offers it.
  assert.ok(!actionsFor(task('deploying', { state: 'merged', schemaWait: null })).includes('approve_schema'));
  assert.ok(!actionsFor(task('live', { state: 'merged', prodState: 'live' })).includes('approve_schema'));
});

test('a task waiting for a database change is under Needs action, not Going live', () => {
  const t = task('deploying', { state: 'merged', schemaWait: 'prod', status: { key: 'deploying', label: 'x', reason: null, next: '', stage: 'Going live', waiting: 'Waiting for database change', link: null, activity: null } } as Partial<Task>);
  assert.equal(matchesView(t, 'waiting'), true);
  assert.equal(matchesView(t, 'deploying'), false);
});

test('plain summary: docs-only PR says nothing to preview and points to the PR', async () => {
  const { plainSummary } = await import('./tasks.ts');
  const p = plainSummary(task('nopreview', { codeChanged: false, summary: 'Added a README and MIT licence. More detail.' }));
  assert.equal(p.did, 'Added a README and MIT licence.');
  assert.match(p.happened, /nothing to preview/);
  assert.doesNotMatch(p.todo + p.happened, /re-run/i);
  assert.match(p.todo, /pull request/);
  for (const k of ['working', 'ready', 'fixing', 'backlog', 'live', 'closed']) {
    const s = plainSummary(task(k));
    assert.ok(s.happened && s.todo, k);
  }
});

test('repo-only and pipeline changes say read and approve, never merge or deploy', async () => {
  const { plainSummary, actionLabel } = await import('./tasks');
  const ready = (over: Partial<Task>) => task('ready', { state: 'pr_open', status: { key: 'ready', label: 'Ready', reason: null, next: '', stage: 'Ready', waiting: 'Awaiting approval: deploy to prod', link: null, activity: null } as never, ...over });
  const repo = ready({ changeType: 'repo', changeAlso: [] });
  assert.equal(plainSummary(repo).kind, 'Repo-only change');
  assert.equal(plainSummary(repo).todo, 'Read the note of what changed, then approve.');
  assert.equal(actionLabel('deploy_prod', repo), 'Approve');
  const pipe = ready({ changeType: 'pipeline' });
  assert.match(plainSummary(pipe).happened, /how deploys run/);
  const app = ready({ changeType: 'app', changeAlso: ['repo'], previewUrl: 'https://x' });
  assert.equal(actionLabel('deploy_prod', app), 'Approve');
  assert.match(plainSummary(app).did, /Also updated the README and docs\./);
});

test('the session\'s note leads the "what you need to do" line', async () => {
  const { plainSummary } = await import('./tasks.ts');
  const p = plainSummary(task('ready', { previewUrl: 'https://x.test/', agentNote: 'Hard refresh to see the change.' }));
  assert.ok(p.todo.startsWith('Hard refresh to see the change.'));
  assert.ok(!plainSummary(task('working', { agentNote: 'x' })).todo.includes('x '));
});

test('plainSummary shows steps and merge safety', async () => {
  const { plainSummary, stepParts } = await import('./tasks.ts');
  assert.deepEqual(stepParts('Run `bash a.sh` now'), [{ text: 'Run ' }, { text: 'bash a.sh', command: true }, { text: ' now' }]);
  const p = plainSummary(task('ready', { changeType: 'repo', agentSteps: ['On your Pi, run `bash a.sh`'], agentSafe: 'Spike only, safe to approve.' }));
  assert.equal(p.steps?.length, 1);
  assert.equal(p.safe, 'Spike only, safe to approve.');
  assert.match(plainSummary(task('ready', { changeType: 'repo' })).safe ?? '', /safe to approve/);
  assert.equal(plainSummary(task('working', { agentSteps: ['x'] })).steps, undefined);
});

test('no line repeats what the card already says, and the next step is an instruction', async () => {
  const { plainSummary, similar } = await import('./tasks.ts');
  assert.equal(similar('Demo task: Add a due-date reminder.', 'Demo task: Add a due-date reminder.'), true);
  assert.equal(similar('Added a README and MIT licence.', 'Add a due-date reminder'), false);
  const ready = (over: Partial<Task>) => task('ready', { previewUrl: 'https://x.test/', state: 'pr_open', status: { key: 'ready', label: 'Ready', reason: null, next: '', stage: 'Preview', waiting: 'Awaiting approval: deploy to staging', link: null, activity: null } as never, ...over });
  const same = plainSummary(ready({ title: 'Add a due-date reminder', requestSummary: 'Demo task: Add a due-date reminder.', summary: 'Demo task: Add a due-date reminder.' }));
  assert.equal(same.did, '');
  assert.equal(same.todo, 'Check the preview, then put it on staging.');
  assert.equal(plainSummary(ready({ summary: 'Added a reminder badge to invoices.' })).did, 'Added a reminder badge to invoices.');
  assert.equal(plainSummary(task('working', { requestSummary: 'Do the thing' })).todo, 'Nothing for now, Claude is working.');
});

test('a plan with open questions offers no merge; once answered it does, worded as a plan', async () => {
  const { nextAction, actionLabel } = await import('./tasks.ts');
  const open = task('plan', { state: 'pr_open', taskType: 'planning', planAnswered: 4, planTotal: 15 });
  assert.deepEqual(actionsFor(open).slice(0, 2), ['fix', 'close']);
  assert.equal(nextAction(open), 'Answer the questions below (4 of 15 answered)');
  const done = task('plan', { state: 'pr_open', taskType: 'planning', planAnswered: 15, planTotal: 15 });
  assert.equal(actionsFor(done)[0], 'deploy_prod');
  assert.equal(actionLabel('deploy_prod', done), 'Approve');
  assert.match(nextAction(done), /change tasks/);
});

test('a task with no preview but passing checks offers Deploy (no preview); failing checks do not', async () => {
  const { actionLabel } = await import('./tasks.ts');
  const st = (stage: string) => ({ key: 'nopreview', label: 'No preview yet', reason: null, next: '', stage, waiting: 'No preview yet: x', link: null, activity: null });
  const ok = task('nopreview', { state: 'pr_open', changeType: 'app', status: st('Review') } as Partial<Task>);
  assert.deepEqual(actionsFor(ok).slice(0, 3), ['deploy_prod', 'fix', 'close']);
  assert.equal(actionLabel('deploy_prod', ok), 'Approve');
  const stuck = task('nopreview', { state: 'pr_open', status: st('Needs you') } as Partial<Task>);
  assert.deepEqual(actionsFor(stuck).slice(0, 2), ['fix', 'close']);
});

import { sortStable, holdGroups, groupKey } from './tasks.ts';

test('sort is by task number, never by activity', () => {
  const a = task('working', { id: 1, updatedAt: '2026-01-03T00:00:00Z' });
  const b = task('working', { id: 2, updatedAt: '2026-01-01T00:00:00Z' });
  const c = task('working', { id: 3, updatedAt: '2026-01-02T00:00:00Z' });
  assert.deepEqual(sortStable([a, b, c], 'desc').map((t) => t.id), [3, 2, 1]);
  assert.deepEqual(sortStable([a, b, c], 'asc').map((t) => t.id), [1, 2, 3]);
});

test('a status read that bumps updatedAt does not change order', () => {
  const a = task('working', { id: 1, updatedAt: '2026-01-01T00:00:00Z' });
  const b = task('working', { id: 2, updatedAt: '2026-01-02T00:00:00Z' });
  const before = sortStable([a, b], 'desc').map((t) => t.id);
  const read = { ...a, updatedAt: new Date().toISOString() };
  assert.deepEqual(sortStable([read, b], 'desc').map((t) => t.id), before);
});

test('while busy, a task that changes group stays put and is counted; text updates in place', () => {
  const a = task('working', { id: 1 });
  const b = task('working', { id: 2 });
  const moved = task('paused', { id: 1 });
  const edited = task('working', { id: 2, title: 'New title' });
  assert.notEqual(groupKey(a), groupKey(moved));
  const r = holdGroups([a, b], [moved, edited], true, null);
  assert.equal(r.list[0].status.key, 'working');
  assert.equal(r.list[1].title, 'New title');
  assert.equal(r.held, 1);
  assert.equal(holdGroups([a, b], [moved, edited], false, null).list[0].status.key, 'paused');
});

test('an open card never changes group, even when idle; new tasks wait while busy', () => {
  const a = task('working', { id: 1 });
  const moved = task('paused', { id: 1 });
  assert.equal(holdGroups([a], [moved], false, 1).list[0].status.key, 'working');
  const fresh = task('working', { id: 9 });
  assert.equal(holdGroups([a], [a, fresh], true, null).list.length, 1);
  assert.equal(holdGroups([a], [a, fresh], false, null).list.length, 2);
});

test('kind: from kind, else from the change type; filter matches also kinds', () => {
  const t = task('ready', { kind: 'database', kindAlso: ['preview'], kindSource: 'predicted' } as Partial<Task>);
  assert.equal(taskKind(t), 'database');
  assert.equal(kindText(t), 'Database (guessed)');
  assert.ok(matchesKind(t, ['preview']));
  assert.ok(!matchesKind(t, ['workflow']));
  assert.equal(taskKind(task('ready', { changeType: 'pipeline' })), 'workflow');
  assert.equal(linkLabel(task('ready', { kind: 'review' } as Partial<Task>)), 'Review changes');
  assert.equal(linkLabel(task('ready', { kind: 'preview' } as Partial<Task>)), 'Preview');
});

import { bulkDeployProgress } from './tasks.ts';
test('bulk deploy notice follows the tasks from queued to live or failed', () => {
  const t = (state: string, prodState: string | null = null) => [1, 2].map((id) => ({ id, state, prodState }));
  assert.equal(bulkDeployProgress([1, 2], t('prod_queued'), 10).detail, 'Merging one by one, live in about 10s.');
  const half = [{ id: 1, state: 'merged', prodState: 'deploying' }, { id: 2, state: 'prod_queued', prodState: null }];
  assert.equal(bulkDeployProgress([1, 2], half, 10).detail, '1 of 2 merged.');
  const live = bulkDeployProgress([1, 2], t('merged', 'live'), 10);
  assert.equal(live.headline, '2 tasks live');
  assert.equal(live.tone, 'ok');
  const bad = bulkDeployProgress([1, 2], [{ id: 1, state: 'merged', prodState: 'live' }, { id: 2, state: 'merged', prodState: 'failed' }], 10);
  assert.deepEqual(bad.failed, [2]);
  assert.equal(bad.tone, 'bad');
});
import { runSpawn } from './tasks.ts';

test('runSpawn lists the created tasks on success', async () => {
  rememberRef(5, 'OP-5'); rememberRef(6, 'OP-6');
  const r = await runSpawn(async () => ({ text: 'Created 2 change tasks: OP-5, OP-6.', ids: [5, 6] }), ['A', 'B']);
  forgetRefs();
  assert.equal(r.ok, true);
  assert.match(r.text, /OP-5 A; OP-6 B/);
});

test('runSpawn reports an error on failure', async () => {
  const r = await runSpawn(async () => { throw new Error('boom'); }, ['A']);
  assert.equal(r.ok, false);
  assert.match(r.text, /boom/);
});

test('every status key is on exactly one board stage, unless closed, archived or not started (Backlog, OP #775)', async () => {
  const { viewOf, VIEWS } = await import('./tasks');
  const keys: Task['status']['key'][] = ['working', 'ready', 'fixing', 'nothing', 'findings', 'done', 'staging', 'live', 'paused', 'closed', 'manual', 'queued_prod', 'deploying', 'awaiting', 'blocked', 'nopreview', 'backlog', 'plan'];
  const tabs = VIEWS.map((v) => v.key);
  for (const k of keys) {
    for (const waiting of [null, 'Waiting for database change']) {
      const t = task(k, { updatedAt: new Date().toISOString(), status: { key: k, label: k, reason: null, next: '', stage: 'Needs you', waiting, link: null, activity: null } } as Partial<Task>);
      const v = viewOf(t);
      if (k === 'closed' || k === 'done' || k === 'backlog') { assert.equal(v, null, k); continue; }
      assert.ok(v && tabs.includes(v), `${k} (${waiting}) has no stage`);
      assert.equal(tabs.filter((tab) => matchesView(t, tab)).length, 1, `${k} (${waiting}) must be on exactly one stage`);
    }
  }
  // An unrecognised key still shows under Needs action.
  assert.equal(viewOf(task('mystery' as never, { updatedAt: new Date().toISOString() })), 'waiting');
});

import { sortNeedsActionFirst, runAfterChoices } from './tasks.ts';
test('Needs action: one Review and approve group, heavier kinds first (database, workflow, preview, review), then the given order', () => {
  const w = { waiting: 'you' } as unknown as Partial<Task>['status'];
  const mk = (id: number, kind: Task['kind']) => task('ready', { id, kind, status: { ...task('ready').status, waiting: w } as Task['status'] });
  const out = sortNeedsActionFirst([mk(1, 'review'), mk(2, 'preview'), mk(3, 'workflow'), mk(4, 'database'), mk(5, 'review')]);
  assert.deepEqual(out.map((t) => t.id), [4, 3, 2, 1, 5]);
});

test('Run after… is offered on idle tasks; a scheduled one can be released or unscheduled', () => {
  const idle = task('ready', { state: 'preview_ready' });
  assert.ok(actionsFor(idle).includes('run_after'));
  assert.ok(!actionsFor(task('working', { state: 'working', runActive: true })).includes('run_after'));
  rememberRef(124, 'OP-124'); rememberRef(1, 'OP-1'); rememberRef(2, 'OP-2');
  const sched = task('awaiting', { state: 'awaiting', schedulePrevState: 'pr_open', dependsOn: [{ taskId: 124, criterion: 'after_live' }] });
  const keys = actionsFor(sched);
  assert.ok(keys.includes('unschedule') && !keys.includes('run_after'));
  assert.equal(scheduleLine(sched)?.startsWith('Runs after OP-124 is live'), true);
  assert.equal(chainText([{ taskId: 1, criterion: 'after_live' }, { taskId: 2, criterion: 'after_ready' }]), 'after OP-1 is live and OP-2 is ready');
  forgetRefs();
});

test('Needs action holds only real decisions: merged, closed and unknown states', () => {
  const recent = new Date().toISOString();
  const merged = (prodState: string | null, key: string) => task(key, { state: 'merged', prodState, updatedAt: recent } as never);
  // merged + live → Live; merged + deploy unknown → Deploying; never Needs action
  const live = merged('live', 'live');
  assert.equal(matchesView(live, 'live'), true);
  assert.equal(matchesView(live, 'waiting'), false);
  const unknown = merged(null, 'deploying');
  assert.equal(matchesView(unknown, 'deploying'), true);
  assert.equal(matchesView(unknown, 'waiting'), false);
  // closed without merging → off the board (Stale, even with a feature row left), never Needs action, even when fresh
  const closed = task('closed', { state: 'closed', updatedAt: recent, feature: { id: 1 } } as never);
  assert.equal(matchesView(closed, 'stale'), true);
  assert.equal(matchesView(closed, 'waiting'), false);
  // kept active by hand: still not a decision
  assert.equal(matchesView(task('closed', { state: 'closed', updatedAt: recent, archiveOverride: 'active' } as never), 'waiting'), false);
  // truly unknown stays visible in Needs action
  assert.equal(matchesView(task('blocked', { updatedAt: recent }), 'waiting'), true);
});

import { needsGroup, hasVisual, checkLine } from './tasks.ts';
test('Needs action groups: six, one each, riskiest wins', () => {
  const t = (o: Partial<Task>) => task('ready', { kind: 'preview', changeType: 'app', previewUrl: 'https://p', ...o } as Partial<Task>);
  assert.equal(needsGroup(t({})), 'preview');
  assert.equal(needsGroup(t({ kind: 'review', changeType: 'repo' })), 'review');
  assert.equal(needsGroup(t({ kind: 'workflow', changeType: 'pipeline' })), 'review');
  assert.equal(hasVisual(t({ kind: 'review', previewUrl: null, models: [{ path: 'a.glb', name: 'a', url: 'u', fileUrl: 'f' }] })), true);
  assert.equal(needsGroup(t({ agentSteps: ['run `x`'] })), 'computer');
  assert.equal(needsGroup(t({ kind: 'planning' })), 'answer');
  assert.equal(needsGroup(t({ kind: 'database' })), 'review');
  assert.equal(needsGroup(t({ schemaWait: 'prod', agentSteps: ['x'] })), 'computer');
  assert.equal(needsGroup(t({ kind: 'workflow', agentSteps: ['x'] })), 'computer');
  assert.equal(needsGroup(t({ kind: 'planning', agentSteps: ['x'] })), 'computer');
  assert.equal(needsGroup(t({ kindAlso: ['database'] } as Partial<Task>)), 'preview');
  const w = { waiting: 'you' } as unknown as Task['status'];
  const mk = (id: number, o: Partial<Task>) => t({ id, status: { ...task('ready').status, waiting: w } as Task['status'], ...o });
  const out = sortNeedsActionFirst([mk(1, { kind: 'review', changeType: 'repo' }), mk(2, {}), mk(3, { agentSteps: ['x'] }), mk(4, { kind: 'planning' })]);
  assert.deepEqual(out.map((x) => x.id), [4, 2, 1, 3]);
  assert.equal(checkLine(t({ agentNote: 'Open the login page and look at the new button. More.' })), 'Open the login page and look at the new button.');
});

test('Awaiting tasks are never in Needs action; Run after lists own project first, then other projects, no merged', () => {
  const aw = task('awaiting', { id: 5, state: 'awaiting', dependsOn: [{ taskId: 1, criterion: 'after_live' }] });
  assert.equal(matchesView(aw, 'waiting'), false);
  assert.equal(matchesView(aw, 'awaiting'), true);
  const me = task('ready', { id: 9, projectId: 1 });
  const list = [aw, task('ready', { id: 7, projectId: 1 }), task('ready', { id: 6, projectId: 2 }), task('closed', { id: 4, projectId: 1, state: 'closed' }), task('live', { id: 3, projectId: 1, state: 'merged' }), me];
  const got = (list2: Task[], q = '') => runAfterChoices(list2, me, q).map((t) => t.id);
  assert.deepEqual(got(list).filter((n) => [5, 7].includes(n)), [7, 5]);
  assert.deepEqual(got(list), [7, 5, 6]);
  assert.ok(!got(list).includes(4) && !got(list).includes(3) && !got(list).includes(9));
  assert.deepEqual(got(list, '#5'), [5]);
});

import { deployAfterChoices, actionsFor as actionsForDA } from './tasks.ts';
test('Deploy after… is offered on a ready task, the picker lists deploying tasks first and skips dead or live ones; awaiting ones can be cancelled', () => {
  const me = task('ready', { id: 273, projectId: 1, state: 'preview_ready', prUrl: 'x' });
  assert.deepEqual(actionsForDA(me).slice(0, 2), ['deploy_prod', 'fix']);
  const mk = (id: number, state: string, o: object = {}) => task('ready', { id, projectId: 1, state, ...o });
  const list = [me, mk(270, 'preview_ready'), mk(271, 'merged', { prodState: 'deploying' }), mk(272, 'merged', { prodState: 'live' }), mk(274, 'closed'), mk(275, 'failed'), mk(276, 'preview_ready', { projectId: 2 })];
  assert.deepEqual(deployAfterChoices(list, me, '').map((t) => t.id), [271, 270, 276]);
  assert.deepEqual(deployAfterChoices(list, me, '#27').map((t) => t.id), [271, 270, 276]);
  const waiting = task('awaiting', { id: 273, state: 'awaiting', deployAfter: { ids: [271] } });
  assert.equal(actionsForDA(waiting)[0], 'cancel_deploy_after');
});

import { deployBlockers, deployChoice, approveWords } from './tasks.ts';
test('the Deploy sheet suggests waiting for a run-alone deploy in progress', () => {
  const me = task('ready', { id: 273, projectId: 1, state: 'preview_ready', kind: 'database' });
  const dep = task('ready', { id: 271, projectId: 1, state: 'merged', prodState: 'deploying', kind: 'database' });
  const ui = task('ready', { id: 272, projectId: 1, state: 'merged', prodState: 'deploying', kind: 'preview' });
  assert.deepEqual(deployBlockers([me, dep, ui], me), [271]);
  assert.deepEqual(deployBlockers([me, dep], task('ready', { id: 5, projectId: 1, kind: 'preview' })), []);
  assert.equal(deployChoice(me), true);
});

test('a follow-up waiting for other tasks can be cancelled', () => {
  const waiting = task('awaiting', { id: 160, state: 'awaiting', sendAfter: { ids: [302] } });
  assert.equal(actionsForDA(waiting)[0], 'cancel_send_after');
});

test('board groups follow the status: a live run is Coding, Checking or Previewing; owner turn, awaiting, backlog and queued have their own', async () => {
  const { viewOf } = await import('./tasks');
  const at = (key: Task['status']['key'], waiting: string | null) =>
    viewOf(task(key, { updatedAt: new Date().toISOString(), status: { key, label: key, reason: null, next: '', stage: 'Preview', waiting, link: null, activity: null } } as Partial<Task>));
  assert.equal(at('ready', 'Awaiting approval: deploy to prod'), 'waiting');
  assert.equal(at('working', null), 'coding');
  assert.equal(at('awaiting', null), 'awaiting');
  assert.equal(at('backlog', null), null); // not started (OP #775): Backlog, not Needs action
  assert.equal(at('queued_prod', null), 'deploying');
  assert.equal(at('blocked', 'The run ended without a result'), 'waiting');
});

import { groupByProject, depsLabel as depsLabelX, parseDeps as parseDepsX } from './tasks.ts';
test('pickers group tasks by project, own project first; cross-project waits name the project', () => {
  const a = task('ready', { id: 1, projectId: 2, projectName: 'Beta' });
  const b = task('ready', { id: 2, projectId: 1, projectName: 'Alpha' });
  const c = task('ready', { id: 3, projectId: 2, projectName: 'Beta' });
  const g = groupByProject([a, b, c], 2);
  assert.deepEqual(g.map((x) => [x.projectName, x.tasks.map((t) => t.id)]), [['Beta', [1, 3]], ['Alpha', [2]]]);
  rememberRef(314, 'OP-314'); rememberRef(5, 'OP-5');
  assert.equal(depsLabelX([{ taskId: 314, criterion: 'after_live', project: 'Alpha' }, { taskId: 5, criterion: 'after_ready' }]), 'Alpha OP-314 (live), OP-5 (ready)');
  assert.deepEqual(parseDepsX('Alpha #314 live, 5 ready'), [{ task_id: 314, criterion: 'after_live' }, { task_id: 5, criterion: 'after_ready' }]);
});

test('no task ever offers a run-it-again button; a Do it task has the single action Done', async () => {
  const { actionLabel } = await import('./tasks');
  const failed = task('fixing', { state: 'merged', prodState: 'failed' } as never);
  assert.ok(!(actionsFor(failed) as string[]).includes('rerun_deploy'));
  const manual = task('manual', { state: 'merged', prodState: 'failed', manual: { env: 'prod' } } as never);
  assert.equal(actionsFor(manual)[0], 'manual_done');
  assert.deepEqual(actionsFor(task('manual', { manual: { env: 'agent' } } as never)).filter((a) => a === 'manual_done'), ['manual_done']);
  assert.equal(actionLabel('manual_done', manual), 'Done');
  assert.equal(actionLabel('manual_done', task('manual', { manual: { env: 'agent' } } as never)), 'Done');
});

test('no task can be moved to a backlog; a not-started task can be started, edited or closed', async () => {
  assert.ok(!actionsFor(task('ready', { state: 'preview_ready' })).includes('to_backlog' as never));
  const { SCOPES } = await import('./tasks');
  assert.deepEqual(SCOPES.map((s) => s.key), ['active', 'stale'], 'the Tasks table is Active and Stale only');
  const parked = task('backlog', { state: 'backlog', backlogPrevState: 'preview_ready' });
  assert.deepEqual(actionsFor(parked).filter((a) => a !== 'archive'), ['start_backlog']);
  assert.deepEqual(actionsFor(task('backlog', { state: 'backlog' })).slice(0, 3), ['start_backlog', 'edit_backlog', 'close']);
});

// Golden tests for mergeSafety (OP #366 T1): today's wording, pinned before T3 changes the words.
import { mergeSafety } from './tasks.ts';
test('mergeSafety: the session line wins, trimmed', () => {
  assert.equal(mergeSafety(task('ready', { agentSafe: '  Spike only, safe to approve. ', changeType: 'pipeline' } as Partial<Task>)), 'Spike only, safe to approve.');
});
test('mergeSafety: by change type when ready or without a preview', () => {
  assert.equal(mergeSafety(task('ready', { changeType: 'repo' } as Partial<Task>)), "Docs or notes only, doesn't touch the app, safe to approve.");
  assert.equal(mergeSafety(task('nopreview', { changeType: 'repo' } as Partial<Task>)), "Docs or notes only, doesn't touch the app, safe to approve.");
  assert.equal(mergeSafety(task('ready', { changeType: 'pipeline' } as Partial<Task>)), 'Changes how deploys run. Read it before you approve.');
});
test('mergeSafety: nothing for app or database changes, or for other statuses', () => {
  assert.equal(mergeSafety(task('ready', { changeType: 'app' } as Partial<Task>)), undefined);
  assert.equal(mergeSafety(task('ready', { changeType: 'database' } as Partial<Task>)), undefined);
  assert.equal(mergeSafety(task('working', { changeType: 'repo' } as Partial<Task>)), undefined);
  assert.equal(mergeSafety(task('ready', { agentSafe: '   ', changeType: 'repo' } as Partial<Task>)), "Docs or notes only, doesn't touch the app, safe to approve.");
});

test('a stuck task shows one Retry button from the central rules', () => {
  const stuck = task('manual', { state: 'merged', stuck: { what: 'the deploy never reported', marked: true, button: 'Retry' } } as Partial<Task>);
  assert.equal(actionsFor(stuck)[0], 'retry_stuck');
  assert.equal(actionsFor(stuck).filter((a) => a === 'retry_stuck').length, 1);
  assert.equal(ACTION_LABEL.retry_stuck, 'Retry');
  const quiet = task('manual', { state: 'merged', stuck: { what: 'x', marked: false, button: 'Retry' } } as Partial<Task>);
  assert.ok(!actionsFor(quiet).includes('retry_stuck'));
});

test('a run lost with its machine shows Run again, and History names the machine round (OP #532)', async () => {
  const { actionLabel, roundLabel } = await import('./tasks.ts');
  const lost = task('manual', { state: 'working', stuck: { what: 'Demo Mac restarted during the run', marked: true, button: 'Run again' } } as Partial<Task>);
  assert.deepEqual(actionsFor(lost), ['retry_stuck']);
  assert.equal(actionLabel('retry_stuck', lost), 'Run again');
  assert.equal(roundLabel({ kind: 'machine', n: 3 } as never), 'Machine');
});

import { offerOrder, moveAcross, SIZE_TEXT } from './tasks.ts';
test('the offer shows the recommended size first and the computer option last', () => {
  assert.deepEqual(offerOrder('one_task'), ['one_task', 'milestones', 'chain', 'computer']);
  assert.deepEqual(offerOrder('milestones'), ['milestones', 'one_task', 'chain', 'computer']);
  assert.equal(offerOrder('nonsense')[0], 'one_task');
  assert.ok(Object.values(SIZE_TEXT).every((t) => t.line.length > 40));
});
test('regrouping milestones moves a step across a boundary and keeps build order', () => {
  const g = [{ title: 'A', steps: [1, 2, 3] }, { title: 'B', steps: [4, 5] }];
  assert.deepEqual(moveAcross(g, 0, 1).map((x) => x.steps), [[1, 2], [3, 4, 5]]);
  assert.deepEqual(moveAcross(g, 1, -1).map((x) => x.steps), [[1, 2, 3, 4], [5]]);
  assert.equal(moveAcross(g, 0, -1), g, 'no group before the first');
  assert.deepEqual(moveAcross([{ title: 'A', steps: [1] }, { title: 'B', steps: [2] }], 1, -1).map((x) => x.steps), [[1, 2]], 'an emptied milestone disappears');
});

import { actionsFor as actionsFor470 } from './tasks.ts';
test('#470: failed tasks get buttons from the rules: Find out / Retry deploy + Deploy after, never Send back for those', () => {
  const diag = task('diagnose', { state: 'failed', status: { ...task('diagnose').status, key: 'diagnose', steps: ['find_out'] } } as never);
  assert.deepEqual(actionsFor470(diag).filter((a) => a === 'fix' || a === 'find_out'), ['find_out']);
  const redeploy = task('redeploy', { state: 'merged' } as never);
  assert.deepEqual(actionsFor470(redeploy).slice(0, 2), ['retry_deploy', 'deploy_after_fix']);
});

test('#527: a diagnosed failure with an unknown cause offers Send back and Re-run checks', () => {
  const t = task('fixing', { state: 'pr_open', prUrl: 'https://x/pull/1', status: { ...task('fixing').status, key: 'fixing', steps: ['send_back', 'retry_checks'] } } as never);
  assert.deepEqual(actionsFor470(t).slice(0, 3), ['fix', 'retry_checks', 'close']);
});

test('every Coding task says where it runs, and only Coding tasks do (OP #528)', async () => {
  const { runsOnLabel, viewOf } = await import('./tasks');
  const fresh = (key: string, over: Partial<Task> = {}) => task(key, { updatedAt: new Date().toISOString(), status: { key, label: key, reason: null, next: '', stage: 'In progress', waiting: null, link: null, activity: null }, ...over } as Partial<Task>);
  const board = [
    fresh('working', { id: 1, runsOn: 'Demo Mac' }),
    fresh('working', { id: 2, runsOn: null }),
    fresh('working', { id: 3 }),
    fresh('ready', { id: 4, runsOn: null }),
    fresh('awaiting', { id: 5 }),
  ];
  assert.deepEqual(board.map((t) => runsOnLabel(t)), ['Demo Mac', 'GitHub', 'GitHub', null, null]);
  assert.equal(board.filter((t) => runsOnLabel(t)).length, board.filter((t) => viewOf(t) === 'coding').length);
});

test('safe labels never throw on unknown values (OP #533)', () => {
  assert.equal(viewLabel('all'), 'All tasks');
  assert.equal(viewLabel('some_new_view'), 'Some new view');
  assert.equal(phaseLabel('install'), 'Install dependencies');
  assert.equal(phaseLabel('warm_up'), 'Warm up');
  assert.equal(kindLabel('mystery'), 'Mystery');
});

test('a working task sits in Coding, Checking or Previewing from its activity; staging and going live have their own column', async () => {
  const { viewOf } = await import('./tasks');
  const at = (key: Task['status']['key'], activity: string | null, waiting: string | null = null) =>
    viewOf(task(key, { updatedAt: new Date().toISOString(), status: { key, label: key, reason: null, next: '', stage: 'In progress', waiting, link: null, activity: activity ? { key: activity, label: activity } : null } } as Partial<Task>));
  assert.equal(at('working', 'agent'), 'coding');
  assert.equal(at('working', 'followup'), 'coding');
  assert.equal(at('working', null), 'coding');
  assert.equal(at('working', 'checks'), 'checking');
  assert.equal(at('working', 'preview'), 'previewing');
  assert.equal(at('staging', null), 'staging');
  assert.equal(at('staging', null, 'Awaiting approval: staging → prod'), 'waiting');
  assert.equal(at('deploying', 'prod'), 'deploying');
});

test('approving while tests run says plainly that the deploy waits, and the task is in Checking, not Needs action', async () => {
  const { actionsFor, actionLabel, viewOf, approveWhileRunning } = await import('./tasks');
  const t = task('working', { state: 'pr_open', updatedAt: new Date().toISOString(), status: { key: 'working', label: 'Working', reason: null, next: '', stage: 'In progress', waiting: null, link: null, activity: { key: 'checks', label: 'Checks running' } } } as Partial<Task>);
  assert.equal(viewOf(t), 'checking');
  assert.equal(approveWhileRunning(t), 'Tests running, deploy waits');
  assert.deepEqual(actionsFor(t).slice(0, 1), ['deploy_prod']);
  assert.equal(actionLabel('deploy_prod', t), 'Approve: tests running, deploy waits');
});

test('chips: where it runs, ticket type and links only; no link, no chip; risk only when the owner decides', async () => {
  const { chipsOf } = await import('./tasks');
  const fresh = (key: string, activity: string | null, over: Partial<Task> = {}) => task(key, { updatedAt: new Date().toISOString(), kind: 'database', status: { key, label: key, reason: null, next: '', stage: 'In progress', waiting: null, link: null, activity: activity ? { key: activity, label: activity } : null }, ...over } as Partial<Task>);
  const mac = chipsOf(fresh('working', 'agent', { runsOn: 'Demo Mac', runUrl: '/run-log?task=1&job=2', prUrl: null }));
  assert.deepEqual(mac.map((c) => [c.label, c.href]), [['Agent: Demo Mac', '/run-log?task=1&job=2'], ['Database', null], ['High risk', null]]);
  const gh = chipsOf(fresh('working', 'agent', { runUrl: 'https://github.com/o/r/actions/runs/9', prUrl: null }));
  assert.deepEqual(gh.map((c) => c.label), ['Agent: GitHub', 'Database', 'High risk']);
  const checks = chipsOf(fresh('working', 'checks', { runUrl: 'https://github.com/o/r/actions/runs/9' }));
  assert.equal(checks[0]!.label, 'GitHub');
  // While checks run, the chip opens the PR's checks on GitHub, not the earlier coding run.
  const stale = chipsOf(fresh('working', 'checks', { runUrl: '/run-log?task=1&job=2', runsOn: 'Demo Mac', prUrl: 'https://github.com/o/r/pull/5' }));
  assert.equal(stale[0]!.href, 'https://github.com/o/r/pull/5/checks');
  // A needs-action task has no where chip and no stage chip; the PR is one Review chip.
  const ready = chipsOf(fresh('ready', null, { status: { key: 'ready', label: 'Ready', reason: null, next: '', stage: 'Review', waiting: 'Awaiting approval', link: null, activity: null }, riskScore: 0.8 } as never));
  assert.deepEqual(ready.map((c) => c.label), ['GitHub', 'Database', 'Review', 'Risk 0.80 high']);
  const noRisk = chipsOf(fresh('ready', null, { status: { key: 'ready', label: 'Ready', reason: null, next: '', stage: 'Review', waiting: 'Awaiting approval', link: null, activity: null }, riskScore: 0.1, prUrl: null } as never));
  assert.deepEqual(noRisk.map((c) => c.label), ['GitHub', 'Database', 'Low risk']);
});

test('status line says what is happening, with the time for running states', async () => {
  const { statusDetail, stageName, updatedLine } = await import('./tasks');
  const now = Date.now();
  const at = (min: number) => new Date(now - min * 60000).toISOString();
  const st = (key: string, activity: string | null, over: object = {}) => ({ key, label: key, reason: null, next: '', stage: 'In progress', waiting: null, link: null, activity: activity ? { key: activity, label: activity } : null, ...over });
  assert.equal(statusDetail(task('working', { updatedAt: at(12), status: st('working', 'agent') } as Partial<Task>), now), 'Coding · 12 min');
  assert.equal(statusDetail(task('working', { updatedAt: at(3), status: st('working', 'checks') } as Partial<Task>), now), 'Checking · 3 min');
  assert.equal(statusDetail(task('fixing', { updatedAt: at(3), status: st('fixing', null, { waiting: 'Send back to fix: merge conflict with main' }) } as Partial<Task>), now), 'Fix merge conflict');
  assert.equal(stageName(task('fixing', { updatedAt: at(3), status: st('fixing', null, { waiting: 'x' }) } as Partial<Task>), now), 'Needs action');
  assert.match(updatedLine(task('ready', { updatedAt: at(180) } as Partial<Task>)), /^3 h ago$/);
});

test('the live light shows only while something runs', async () => {
  const { hasLiveRun } = await import('./tasks');
  const st = (key: string, activity: string | null, over: object = {}) => ({ key, label: key, reason: null, next: '', stage: 'In progress', waiting: null, link: null, activity: activity ? { key: activity, label: activity } : null, ...over });
  const mk = (key: string, activity: string | null) => task(key, { updatedAt: new Date().toISOString(), status: st(key, activity) } as Partial<Task>);
  assert.equal(hasLiveRun(mk('working', 'agent')), true);
  assert.equal(hasLiveRun(mk('working', 'checks')), true);
  assert.equal(hasLiveRun(mk('working', 'preview')), true);
  assert.equal(hasLiveRun(mk('deploying', null)), true);
  assert.equal(hasLiveRun(mk('paused', null)), false);
  assert.equal(hasLiveRun(mk('awaiting', null)), false);
  assert.equal(hasLiveRun(mk('backlog', null)), false);
  assert.equal(hasLiveRun(mk('live', null)), false);
});

test('Pause says what it can stop: the agent only, not the Actions runs', async () => {
  const { stopNote } = await import('./tasks');
  const at = (activity: string, over: Partial<Task> = {}) => task('working', { updatedAt: new Date().toISOString(), runActive: true, status: { key: 'working', label: 'w', reason: null, next: '', stage: 'In progress', waiting: null, link: null, activity: { key: activity, label: activity } }, ...over } as Partial<Task>);
  assert.match(stopNote(at('agent', { runsOn: 'Demo Mac' }))!, /stops the agent on Demo Mac mid-way/);
  assert.match(stopNote(at('agent'))!, /cancels the coding run on GitHub mid-way/);
  assert.match(stopNote(at('checks'))!, /cannot be cancelled/);
  assert.equal(stopNote(task('awaiting')), null);
});

test('a task the owner just acted on is never held back, even while busy', () => {
  const a = task('working', { id: 1 });
  const moved = task('paused', { id: 1 });
  const r = holdGroups([a], [moved], true, 1, Date.now(), [1]);
  assert.equal(r.list[0].status.key, 'paused');
  assert.equal(r.held, 0);
});

import { chainOrder, afterMarker, KIND_LIST, kindOptionLabel, diagnosisFields } from './tasks';
test('chainOrder lists a task after the one it waits for', () => {
  const mk = (id: number, waitIds: number[]) => ({ id, number: id, waits: { kind: 'deps', total: waitIds.length, reason: null, items: waitIds.map((w) => ({ id: w, number: w, title: '', state: 'Awaiting' })) } }) as unknown as Parameters<typeof chainOrder>[0][number];
  const a = mk(1, [3]), b = mk(2, []), c = mk(3, [2]);
  assert.deepEqual(chainOrder([a, b, c]).map((t) => t.id), [2, 3, 1]);
  assert.equal(afterMarker(a, [a, b, c]), 3);
  assert.equal(afterMarker(b, [a, b, c]), null);
});

test('a diagnosis card: Turn into fix task first, then Ask more, Close and Approve findings', async () => {
  const { actionLabel, sendBackLabel, taskKind, kindText, matchesKind, ACTION_LABEL, plainSummary } = await import('./tasks.ts');
  const d = task('diagnosis', { state: 'pr_open', taskType: 'diagnosis', diagnosisConfidence: 'likely', diagnosisFixes: 2 });
  const keys = actionsFor(d);
  assert.deepEqual(keys.slice(0, 4), ['fix_task', 'fix', 'close', 'deploy_prod']);
  assert.deepEqual(keys.slice(0, 4).map((k) => (k === 'fix' ? sendBackLabel(d) : actionLabel(k, d))), ['Turn into fix task', 'Ask more', 'Merge and close', 'Approve findings']);
  assert.equal(actionLabel('close', { ...d, runActive: true }), 'Close');
  assert.equal(actionLabel('close', { ...d, taskType: 'change' }), 'Close');
  assert.equal(ACTION_LABEL.fix_task, 'Turn into fix task');
  assert.equal(taskKind(d), 'diagnosis');
  assert.equal(kindText(d), 'Diagnosis');
  const { typeLabel } = await import('./tasks.ts');
  assert.equal(typeLabel(d), 'Diagnosis');
  assert.equal(typeLabel({ ...d, kind: 'review' } as never), 'Diagnosis');
  assert.equal(typeLabel(task('ready', { taskType: 'change' } as never)), 'Code change');
  assert.ok(matchesKind(d, ['diagnosis']));
  assert.ok(!matchesKind(d, ['planning']));
  assert.match(plainSummary(d).todo, /turn them into a fix task/);
  assert.deepEqual(actionsFor(task('diagnosis', { state: 'merged', taskType: 'diagnosis' })).includes('fix_task'), false);
});

import { upsertTask } from './live.ts';

test('a pushed task keeps the machine name the list read gave it (task 619)', () => {
  const listed = task('working', { runsOn: 'Demo Mac' } as Partial<Task>);
  const { runsOn: _r, ...pushed } = task('working', { title: 'T2' } as Partial<Task>) as Task & { runsOn?: string };
  const next = upsertTask([listed], pushed as Task);
  assert.equal(next[0]!.title, 'T2');
  assert.equal((next[0] as Task & { runsOn?: string }).runsOn, 'Demo Mac');
  // a push that does carry it wins
  assert.equal((upsertTask(next, { ...pushed, runsOn: null } as unknown as Task)[0] as Task & { runsOn?: string | null }).runsOn, null);
});

test('the Create sheet offers Diagnosis and sends symptom and since only for it', () => {
  assert.ok(KIND_LIST.includes('diagnosis'));
  assert.equal(kindOptionLabel('diagnosis'), 'Diagnosis');
  assert.deepEqual(diagnosisFields('diagnosis', '  Exports time out ', ' '), { symptom: 'Exports time out', since: undefined });
  assert.deepEqual(diagnosisFields('diagnosis', 'x', 'since Monday'), { symptom: 'x', since: 'since Monday' });
  assert.deepEqual(diagnosisFields('preview', 'x', 'y'), {});
  assert.deepEqual(diagnosisFields('', 'x', 'y'), {});
});

test('every approve offers the now/after sheet, with wording per type (#624)', () => {
  const mk = (o: Partial<Task>) => task('ready', { id: 1, projectId: 1, state: 'preview_ready', ...o } as Partial<Task>);
  const cases = [mk({}), mk({ taskType: 'planning' }), mk({ taskType: 'diagnosis' }), mk({ changeType: 'repo' }), mk({ changeType: 'pipeline' }), mk({ changeType: 'app' })];
  const dep = task('ready', { id: 2, projectId: 1, state: 'merged', prodState: 'deploying' });
  for (const t of cases) {
    assert.equal(deployChoice(t), true);
    assert.deepEqual(deployAfterChoices([t, dep], t, '').map((x) => x.id), [2]);
  }
  assert.equal(approveWords(mk({ changeType: 'repo' })).after, 'Merge after…');
  assert.equal(approveWords(mk({ taskType: 'diagnosis' })).now, 'Merge now');
  assert.equal(approveWords(mk({ changeType: 'app' })).after, 'Go live after…');
});

// OP #665: the per-project ref is the one number people see and type.
import { matchesSearch } from './tasks.ts';

test('search finds a task by its ref in any spoken form, and a bare number by id or per-project number', () => {
  const t = task('working', { id: 663, ref: 'OP-625', title: 'Site or landing folder decision' } as Partial<Task>);
  for (const q of ['OP-625', 'op625', 'op 625', 'Op-625', '#663', '663', '625']) assert.equal(matchesSearch(t, q), true, q);
  for (const q of ['OP-7', 'VIB-625', '66']) assert.equal(matchesSearch(t, q), false, q);
  assert.equal(matchesSearch(t, 'landing'), true);
});

test('dependency text names tasks by ref once the ref is known, else a deleted task', () => {
  forgetRefs();
  const deps = [{ taskId: 663, criterion: 'after_live' as const }];
  assert.equal(chainText(deps), 'after a deleted task is live');
  rememberRef(663, 'OP-625');
  assert.equal(chainText(deps), 'after OP-625 is live');
  forgetRefs();
});

test('a task in a feature never shows a stage the feature owns (OP #673)', async () => {
  const { stageName, hasTaskSettings } = await import('./tasks');
  const feature = { id: 1, number: 2, title: 'F', stageLabel: 'Building', taskState: 'in_feature', tasksIn: 1, tasksTotal: 2, machine: 'Always GitHub', agent: 'Sonnet' };
  const t = { status: { key: 'live', label: 'Live', waiting: null }, updatedAt: new Date().toISOString(), feature } as unknown as Task;
  assert.equal(stageName(t), 'In feature');
  assert.equal(hasTaskSettings(t), true);
});

test('a task approved into its feature shows In feature, not Needs action, until the feature owes the owner something', () => {
  const inF = (owes: boolean) => task('ready', { inFeature: { id: 3, number: 2, title: 'F', owes } });
  assert.equal(matchesView(inF(false), 'infeature'), true);
  assert.equal(matchesView(inF(false), 'waiting'), false);
  assert.equal(viewLabel('infeature'), 'In feature');
  assert.equal(matchesView(inF(true), 'waiting'), true);
  assert.equal(matchesView(inF(true), 'infeature'), false);
  assert.equal(matchesView(task('ready'), 'waiting'), true);
});

// OP #705: one place decides the main approve button; a task in an open feature can only be approved into it, never to main.
test('a task in an open feature shows "Approve into feature" with its target line, on every action path', async () => {
  const { actionLabel, approveFor } = await import('./tasks.ts');
  const feature = { id: 1, number: 47, ref: 'OP-F47', title: 'F', stageLabel: 'Building', taskState: 'waiting', tasksIn: 0, tasksTotal: 2, machine: 'm', agent: 'a' };
  for (const key of ['ready', 'nopreview', 'plan', 'diagnosis']) {
    const t = task(key, { feature, status: { key, label: key, reason: null, next: '', stage: key === 'nopreview' ? 'Review' : 'Ready', waiting: null, link: null, activity: null } } as Partial<Task>);
    const keys = actionsFor(t);
    for (const bad of ['deploy_prod', 'promote', 'deploy_staging']) assert.ok(!keys.includes(bad as never), `${key}: ${bad} must not be offered`);
    if (keys.length) assert.ok(keys.includes('approve_feature'));
  }
  const ready = task('ready', { feature } as Partial<Task>);
  assert.equal(actionsFor(ready)[0], 'approve_feature');
  assert.equal(actionLabel('approve_feature', ready), 'Approve into feature');
  assert.equal(approveFor(ready).line, 'Merges into feature OP-F47, goes live when the feature does');
  assert.equal(approveFor(ready).target, 'feature');
});

test('a task already in its feature, or rejected, has no approve button; a legacy task with no feature keeps its real action', () => {
  const feature = (taskState: string) => ({ id: 1, number: 47, ref: 'OP-F47', title: 'F', stageLabel: 'Building', taskState, tasksIn: 1, tasksTotal: 2, machine: 'm', agent: 'a' });
  for (const s of ['in_feature', 'rejected', 'taken_out']) assert.ok(!actionsFor(task('ready', { feature: feature(s) } as Partial<Task>)).includes('approve_feature'));
  const legacy = task('ready');
  assert.equal(actionsFor(legacy)[0], 'deploy_prod');
  assert.equal(ACTION_LABEL.deploy_prod, 'Approve');
});

// OP #730 / #738: Stale is the Tasks table's only place for a finished, never-merged task; there is no Tasks Archive.
test('a closed, never-merged task is Stale with or without a feature row, labelled Closed; a merged one is not stale', async () => {
  const closed = task('closed', { state: 'closed', feature: null } as Partial<Task>);
  assert.equal(matchesView(closed, 'stale'), true);
  const inFeature = task('closed', { state: 'closed', feature: { id: 1 } } as unknown as Partial<Task>);
  assert.equal(matchesView(inFeature, 'stale'), true);
  const { stageName } = await import('./tasks');
  assert.equal(stageName(inFeature), 'Closed');
  assert.ok(!/archived/i.test(stageName(inFeature)));
  const merged = task('live', { state: 'merged', archiveOverride: 'archived', feature: null } as Partial<Task>);
  assert.equal(matchesView(merged, 'stale'), false);
});

// OP #762: an approve that merged nothing (conflict resolver started) is a notice, never a live Approve; the row says what is happening.
test('approveOutcome: a conflict result is not merged; the row reads Fixing a conflict, not Coding, with no approve button', async () => {
  const { approveOutcome, statusDetail, stageName } = await import('./tasks.ts');
  assert.deepEqual(approveOutcome({ merged: false, text: 'Not merged yet: x' }), { merged: false, text: 'Not merged yet: x' });
  assert.equal(approveOutcome({ text: 'Approved.' }).merged, true);
  assert.equal(approveOutcome(null).merged, true);
  const feature = { id: 1, number: 74, ref: 'OP-F74', title: 'F', stageLabel: 'Building', taskState: 'waiting', tasksIn: 1, tasksTotal: 2, machine: 'm', agent: 'a', fixingConflict: true };
  const now = Date.now();
  const t = task('working', { feature, runActive: true, updatedAt: new Date(now - 60_000).toISOString(), status: { key: 'working', label: 'working', reason: null, next: '', stage: 'Coding', waiting: null, link: null, activity: 'agent' } } as Partial<Task>);
  assert.equal(stageName(t, now), 'Fixing a conflict');
  assert.match(statusDetail(t, now), /^Fixing a conflict/);
  assert.ok(!actionsFor(t).includes('approve_feature'));
  const plain = { ...t, feature: { ...feature, fixingConflict: false } } as Task;
  assert.equal(stageName(plain, now), 'Coding');
});

test('a task waiting long for an offline machine offers "Run it on GitHub instead" (OP #771)', () => {
  const waiting = task('blocked', { state: 'queued', machineOffline: { name: 'Demo Mac', long: true } });
  assert.equal(actionsFor(waiting)[0], 'run_on_github');
  assert.equal(ACTION_LABEL.run_on_github, 'Run it on GitHub instead');
  const brief = task('awaiting', { state: 'queued', machineOffline: { name: 'Demo Mac', long: false } });
  assert.ok(!actionsFor(brief).includes('run_on_github'));
});
