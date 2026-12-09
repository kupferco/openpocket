import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardGroup, isArchived, shouldAutoArchiveClosed, isSharedPreview, spoken, taskStatus, type StatusInput } from './status.js';

const base: StatusInput = {
  state: 'pr_open', runActive: false, lastNote: null, summary: null, followups: 0,
  previewUrl: null, checks: null, checksDetail: null, conflicts: false,
};
const s = (o: Partial<StatusInput>) => taskStatus({ ...base, ...o });

test('a running session is Working', () => {
  assert.equal(s({ state: 'working', runActive: true }).key, 'working');
  assert.equal(s({ state: 'queued', runActive: true }).label, 'Working…');
});

test('preview ready with passing checks is Ready for you', () => {
  const r = s({ state: 'preview_ready', previewUrl: 'https://p', checks: 'passed' });
  assert.equal(r.key, 'ready');
  assert.equal(r.next, 'try the preview, then approve');
});

test('an open PR with conflicts and a follow-up running is Working, never "PR open"', () => {
  const r = s({ conflicts: true, runActive: true });
  assert.equal(r.key, 'working');
  assert.equal(r.next, 'nothing, OpenPocket is fixing conflicts');
});

test('conflicts with nothing running need fixing, with the reason', () => {
  const r = s({ conflicts: true, previewUrl: 'https://p', state: 'preview_ready' });
  assert.equal(r.key, 'fixing');
  assert.equal(r.reason, 'Merge conflicts with main');
});

test('failing checks need fixing and name the checks; running checks are Working', () => {
  assert.equal(s({ checks: 'failed', checksDetail: 'CI' }).reason, 'Checks failing: CI');
  assert.equal(s({ checks: 'running', state: 'preview_ready' }).key, 'working');
});

test('a failed run or rejected push needs fixing with the first line of the note', () => {
  const r = s({ state: 'failed', lastNote: 'The push failed, so nothing reached GitHub.\n\nGit said: rejected' });
  assert.equal(r.key, 'diagnose');
  assert.equal(r.reason, 'The push failed, so nothing reached GitHub.');
});

test('no changes shows the run summary, falling back to the note', () => {
  assert.equal(s({ state: 'no_changes', summary: 'Already done.', lastNote: 'Claude finished' }).reason, 'Already done.');
  assert.equal(s({ state: 'no_changes', lastNote: 'Claude finished' }).reason, 'Claude finished');
});

test('deployed and stopped states', () => {
  assert.equal(s({ state: 'on_staging' }).label, 'On staging');
  assert.equal(s({ state: 'merged', prodState: 'live' }).label, 'Live');
  assert.equal(s({ state: 'stopped' }).label, 'Paused');
  assert.equal(s({ state: 'stopped' }).key, 'paused');
  assert.equal(s({ state: 'closed' }).key, 'closed');
});

test('archiving: only finished tasks, only after 7 days', () => {
  const now = Date.parse('2026-02-20T00:00:00Z');
  const old = '2026-02-01T00:00:00Z';
  const recent = '2026-02-18T00:00:00Z';
  assert.equal(isArchived(s({ state: 'merged', prodState: 'live' }), old, now), true);
  assert.equal(isArchived(s({ state: 'merged', prodState: 'live' }), recent, now), false);
  assert.equal(isArchived(s({ state: 'no_changes' }), old, now), true);
  assert.equal(isArchived(s({ state: 'stopped' }), old, now), false); // paused waits for a decision
  assert.equal(isArchived(s({ state: 'closed' }), old, now), true);
  assert.equal(isArchived(s({ state: 'on_staging' }), old, now), false);
  assert.equal(isArchived(s({ state: 'failed' }), old, now), false);
});

test('spoken reads as one sentence plus the next step', () => {
  assert.equal(spoken(s({ conflicts: true })), 'Failed. Send back to fix: Merge conflicts with main. Next: send it back to fix.');
  assert.equal(spoken(s({ state: 'working', runActive: true })), 'Working. Next: nothing, Claude is working on a follow-up.');
});

const withPreview = { state: 'preview_ready', previewUrl: 'https://p', checks: 'passed' } as const;

test('a cancelled preview deploy needs fixing, never Ready for you', () => {
  const r = s({ ...withPreview, previewDeploy: 'cancelled' });
  assert.equal(r.key, 'fixing');
  assert.equal(r.reason, 'Cancelled with no newer deploy, re-run it');
  assert.equal(spoken(r), 'Failed. Send back to fix: Cancelled with no newer deploy, re-run it. Next: send it back to fix.');
});

test('a failed preview deploy needs fixing', () => {
  const r = s({ ...withPreview, previewDeploy: 'failed' });
  assert.equal(r.key, 'diagnose');
  assert.equal(r.reason, 'Preview deploy failed');
});

test('a failing check needs fixing even with a preview link', () => {
  const r = s({ ...withPreview, checks: 'failed', checksDetail: 'Deploy', previewDeploy: null });
  assert.equal(r.key, 'fixing');
  assert.equal(r.reason, 'Checks failing: Deploy');
});

test('a preview deploy that is still running is Working', () => {
  assert.equal(s({ ...withPreview, previewDeploy: 'running' }).key, 'working');
});

test('success on the latest commit is Ready for you', () => {
  const r = s({ ...withPreview, previewDeploy: 'success' });
  assert.equal(r.key, 'ready');
  assert.equal(r.next, 'try the preview, then approve');
});

test('a PR with no app code is Ready for you with nothing to preview', () => {
  const r = s({ state: 'pr_open', codeChanged: false, checks: 'passed' });
  assert.equal(r.key, 'ready');
  assert.equal(r.next, 'read the note of what changed, then approve');
});

test('a project with no preview workflow is Ready once checks pass, never No preview yet', () => {
  assert.equal(s({ state: 'pr_open', noPreviewHost: true, checks: 'passed' }).key, 'ready');
  assert.equal(s({ state: 'pr_open', noPreviewHost: true, checks: 'running' }).key, 'working');
  assert.equal(s({ state: 'pr_open', noPreviewHost: true, checks: 'failed' }).key, 'fixing');
  assert.equal(s({ state: 'pr_open', noPreviewHost: false, checks: 'passed' }).key, 'nopreview');
});

test('a closed investigation is Done and archived at once', () => {
  const r = s({ state: 'closed', codeChanged: false });
  assert.equal(r.key, 'done');
  assert.equal(isArchived(r, new Date().toISOString()), true);
});

test('shared previews are told apart from per-PR ones', () => {
  assert.equal(isSharedPreview('https://viber-preview-abc-nw.a.run.app'), true);
  assert.equal(isSharedPreview('https://openpocket-pr-13-abc-nw.a.run.app'), false);
  assert.equal(isSharedPreview(null), false);
});

test('two pills: stage always, waiting only when the owner is waited on', () => {
  const ready = s({ ...withPreview, previewDeploy: 'success' });
  assert.equal(ready.stage, 'Preview');
  assert.equal(ready.waiting, 'Awaiting approval');
  assert.equal(s({ ...withPreview, previewDeploy: 'success', stagingFirst: true }).waiting, 'Awaiting approval');
  assert.equal(s({ state: 'on_staging' }).waiting, 'Awaiting approval: staging → prod');
  assert.equal(s({ state: 'on_staging' }).stage, 'Staging');
  assert.equal(s({ ...withPreview, previewDeploy: 'cancelled' }).waiting, 'Send back to fix: Cancelled with no newer deploy, re-run it');
  assert.equal(s({ state: 'failed', lastNote: 'x' }).stage, 'Failed');
  assert.equal(s({ codeChanged: false }).waiting, 'Awaiting approval');
  for (const state of ['stopped', 'no_changes']) assert.equal(s({ state }).waiting, null);
  assert.equal(s({ state: 'merged', prodState: 'live' }).stage, 'Live');
  assert.equal(s({ state: 'working', runActive: true }).stage, 'In progress');
  assert.equal(s({ state: 'closed' }).stage, 'Closed');
});

test('voice says the same thing as the pills', () => {
  assert.equal(spoken(s({ ...withPreview, previewDeploy: 'success' })), 'Preview. Awaiting approval. Next: try the preview, then approve.');
  assert.equal(spoken(s({ state: 'on_staging' })), 'Staging. Awaiting approval: staging to prod. Next: try it on staging, then approve it going live.');
});

test('a merged or closed task has no preview to open', async () => {
  const { previewGone } = await import('./status.js');
  assert.equal(previewGone('merged'), true);
  assert.equal(previewGone('closed'), true);
  for (const st of ['queued', 'working', 'pr_open', 'preview_ready', 'on_staging', 'stopped', 'failed']) assert.equal(previewGone(st), false, st);
});

const merged = (prodState: string | null) => s({ state: 'merged', prodState, prodRunUrl: 'https://gh/run/1' });

test('activity chip per state', () => {
  assert.equal(s({ state: 'working', runActive: true }).activity?.label, 'Agent working');
  assert.equal(s({ runActive: true, followups: 1 }).activity?.label, 'Follow-up queued');
  assert.equal(s({ state: 'preview_ready', checks: 'running' }).activity?.label, 'Checks running');
  assert.equal(s({ state: 'preview_ready', previewDeploy: 'running' }).activity?.label, 'Building preview');
  // Same words as the stage chip, so no second chip.
  assert.equal(merged('deploying').stage, 'Going live');
  assert.equal(merged('deploying').activity, null);
  assert.equal(merged('approval').activity?.label, 'Waiting for GitHub approval');
  assert.equal(merged('schema').activity?.label, 'Waiting for database approval');
  assert.equal(merged('failed').activity?.label, 'Send back to fix');
  assert.equal(s({ manual: 'Needs the owner' }).activity?.label, 'Do it');
  assert.equal(merged('live').activity, null);
  assert.equal(s({ state: 'preview_ready', previewUrl: 'https://p', checks: 'passed' }).activity, null);
});

test('spoken says the activity', () => {
  assert.match(spoken(s({ state: 'preview_ready', checks: 'running' })), /Now: Checks running/);
});

import { sendBackText as _sendBackText } from './sendback.js';
import test_ from 'node:test';
import assert_ from 'node:assert/strict';
test_('continuing a paused task needs no note', () => {
  assert_.equal(_sendBackText({ status: { key: 'paused' } }, ''), 'Carry on where you left off.');
  assert_.equal(_sendBackText({ status: { key: 'paused' } }, ' go on '), 'go on');
});

test('a docs-only PR with a preview is Ready for you as Review, not Findings ready', () => {
  const r = s({ state: 'preview_ready', previewUrl: 'https://p', checks: 'passed', codeChanged: false });
  assert.equal(r.stage, 'Review');
  assert.equal(r.next, 'read the note of what changed, then approve');
});

test('a docs-only PR with no preview is Ready for you', () => {
  assert.equal(s({ state: 'pr_open', codeChanged: false }).key, 'ready');
});

test('a database change waiting is Needs action, in prod and on staging', () => {
  const prod = merged('schema');
  assert.equal(prod.waiting, 'Waiting for database change');
  const staging = taskStatus({ ...base, state: 'on_staging', schemaWait: 'staging' } as never);
  assert.equal(staging.waiting, 'Waiting for database change');
  assert.equal(taskStatus({ ...base, state: 'on_staging' } as never).waiting, 'Awaiting approval: staging → prod');
});

test('repo-only and pipeline changes are Ready with a merge, not a deploy', () => {
  const repo = s({ state: 'pr_open', changeType: 'repo', codeChanged: false, checks: 'passed' });
  assert.equal(repo.key, 'ready');
  assert.equal(repo.waiting, 'Awaiting approval');
  const pipe = s({ state: 'pr_open', changeType: 'pipeline', codeChanged: true, checks: 'passed' });
  assert.equal(pipe.key, 'ready');
  assert.equal(pipe.waiting, 'Awaiting approval');
});

test('CAD-only task with no preview: review the 3D model is the one next step', () => {
  const r = s({ state: 'pr_open', checks: 'passed', hasModels: true, noPreviewHost: true, changeType: 'repo' });
  assert.equal(r.key, 'ready');
  assert.match(r.next, /3D model/);
  assert.notEqual(s({ state: 'pr_open', checks: 'passed', hasModels: false }).key, 'ready');
});

test('no deploy pipeline: Ready to merge, never "No preview yet", and no deploy wording', () => {
  const r = s({ state: 'pr_open', noPreviewHost: true, noPipeline: true, checks: 'passed', codeChanged: true });
  assert.equal(r.key, 'ready');
  assert.equal(r.next, 'read the note of what changed, then approve');
  assert.equal(r.waiting, 'Awaiting approval');
});

test('with a pipeline and no preview host the next step is still deploy', () => {
  const r = s({ state: 'pr_open', noPreviewHost: true, checks: 'passed', codeChanged: true });
  assert.equal(r.next, 'read the note of what changed, then approve');
});

test('a merged task on a no-pipeline project is Live', () => {
  assert.equal(s({ state: 'merged', prodState: 'live', noPipeline: true }).key, 'live');
});

test('a planning task never says "no preview yet": it asks for the open questions', () => {
  const r = s({ state: 'pr_open', taskType: 'planning', checks: 'passed', planAnswered: 4, planTotal: 15 });
  assert.equal(r.key, 'plan');
  assert.equal(r.stage, 'Needs you');
  assert.match(r.next, /4 of 15 answered/);
  assert.match(r.waiting ?? '', /answer 11 open questions/);
  assert.equal(s({ state: 'pr_open', taskType: 'planning', checks: 'passed' }).key, 'plan');
});

test('a fully answered plan offers tasks or merging; no questions means read and merge', () => {
  assert.match(s({ state: 'pr_open', taskType: 'planning', checks: 'passed', planAnswered: 3, planTotal: 3 }).next, /change tasks, or merge the plan/);
  assert.match(s({ state: 'pr_open', taskType: 'planning', checks: 'passed', planAnswered: 0, planTotal: 0 }).next, /read the plan/);
});

test('a change task with no preview link is unchanged', () => {
  assert.equal(s({ state: 'pr_open', checks: 'passed' }).key, 'nopreview');
});

test('a docs-only change with a preview link is Review, not Preview', () => {
  const r = s({ state: 'preview_ready', previewUrl: 'https://p', checks: 'passed', changeType: 'repo', codeChanged: false });
  assert.equal(r.key, 'ready');
  assert.equal(r.stage, 'Review');
  assert.match(r.next, /read the note of what changed/);
  assert.doesNotMatch(r.next, /preview/);
});

test('a project with no preview host shows Review', () => {
  const r = s({ state: 'pr_open', noPreviewHost: true, checks: 'passed' });
  assert.equal(r.stage, 'Review');
});

test('an app change with a preview stays Preview', () => {
  const r = s({ state: 'preview_ready', previewUrl: 'https://p', checks: 'passed', changeType: 'app', codeChanged: true });
  assert.equal(r.stage, 'Preview');
  assert.match(r.next, /try the preview/);
});

test('no preview but checks passed is Review with a deployable PR, not stuck', () => {
  const r = s({ state: 'pr_open', checks: 'passed' });
  assert.equal(r.key, 'nopreview');
  assert.equal(r.stage, 'Review');
});

test('no preview and checks failing or running never reach Review', () => {
  assert.equal(s({ state: 'pr_open', checks: 'failed' }).stage, 'Failed');
  assert.equal(s({ state: 'pr_open', checks: 'running' }).key, 'working');
});

test('a deploy that did not start is not "Awaiting approval: deploy"', async () => {
  const { DEPLOY_NOT_STARTED } = await import('./status.js');
  const r = s({ state: 'pr_open', previewUrl: 'https://p', checks: 'passed', lastNote: `${DEPLOY_NOT_STARTED} There is no open pull request for this task.` });
  assert.equal(r.waiting, 'Going live did not start');
  assert.match(r.reason ?? '', /no open pull request/);
});

test('CAD project: renders make it ready, none means no preview and never a code link', () => {
  const none = s({ previewKind: 'cad', checks: 'passed', codeChanged: false, changeType: 'repo' });
  assert.equal(none.key, 'nopreview');
  assert.doesNotMatch(none.next + (none.reason ?? ''), /pull request|diff/i);
  const withImages = s({ previewKind: 'cad', checks: 'passed', hasImages: true, codeChanged: false, changeType: 'repo' });
  assert.equal(withImages.key, 'ready');
  assert.match(withImages.next, /renders/);
  assert.equal(s({ previewKind: 'cad', checks: 'passed', hasModels: true }).key, 'ready');
});

test('a merged task with a database wait needs action even without prod_state, and unknown states are not hidden', () => {
  const a = s({ state: 'merged', prodState: null, schemaWait: 'prod' });
  assert.equal(a.waiting, 'Waiting for database change');
  const b = s({ state: 'weird' });
  assert.equal(b.key, 'blocked');
  assert.equal(b.waiting, 'Unknown state: weird');
});

test('a task sent back with continue_task is In progress at once, and returns to Needs action when the run ends', () => {
  const fail = { category: 'owner', kind: 'deploy', step: 'x', line: 'permission denied', runUrl: '' } as never;
  // Before: merge conflicts need a send-back (Needs action).
  const before = s({ state: 'preview_ready', conflicts: true, previewUrl: 'https://p' });
  assert.equal(before.key, 'fixing');
  assert.notEqual(before.waiting, null);
  // Dispatched: state queued, run active, stale flags still set. Must be working with nothing waiting.
  for (const stale of [{ conflicts: true }, { failure: fail }, { manual: 'run a script' }, { lastNote: 'x', checks: 'failed' as const }]) {
    const d = s({ state: 'queued', runActive: true, followups: 1, ...stale });
    assert.equal(d.key, 'working', JSON.stringify(stale));
    assert.equal(d.waiting, null);
  }
  const failedRound = s({ state: 'failed', runActive: true, lastNote: 'The run failed' });
  assert.equal(failedRound.key, 'working');
  // Run ends and still conflicts: back to Needs action.
  const after = s({ state: 'preview_ready', runActive: false, conflicts: true, previewUrl: 'https://p' });
  assert.equal(after.key, 'fixing');
  assert.notEqual(after.waiting, null);
});

test('closed PR: archived at once, never a decision; merged tasks are live or deploying', () => {
  const now = Date.now();
  const fresh = new Date(now).toISOString();
  const closed = s({ state: 'closed' });
  assert.equal(closed.key, 'closed');
  assert.equal(isArchived(closed, fresh, now), true);
  assert.equal(s({ state: 'merged', prodState: 'live' }).key, 'live');
  assert.equal(s({ state: 'merged', prodState: null }).key, 'deploying');
  assert.equal(s({ state: 'merged', prodState: null }).waiting, null);
  assert.equal(s({ state: 'bogus' }).key, 'blocked');
});

test('auto-archive applies only to closed tasks with nothing running, queued or kept by hand', () => {
  const base = { state: 'closed', runActive: false, archiveOverride: null, followups: [] as unknown[] };
  assert.equal(shouldAutoArchiveClosed(base), true);
  assert.equal(shouldAutoArchiveClosed({ ...base, runActive: true }), false);
  assert.equal(shouldAutoArchiveClosed({ ...base, followups: [1] }), false);
  assert.equal(shouldAutoArchiveClosed({ ...base, archiveOverride: 'active' }), false);
  assert.equal(shouldAutoArchiveClosed({ ...base, archiveOverride: 'archived' }), false);
  assert.equal(shouldAutoArchiveClosed({ ...base, state: 'merged' }), false);
});

test('board: a finished task waiting for the owner is Needs action, never In progress', () => {
  const r = s({ state: 'preview_ready', previewUrl: 'https://p', checks: 'passed' });
  assert.equal(r.next, 'try the preview, then approve');
  assert.equal(boardGroup(r), 'Needs action');
});

test('board: a state of working with no live run is not Working', () => {
  const r = s({ state: 'working', runActive: false });
  assert.notEqual(r.key, 'working');
  assert.equal(boardGroup(r), 'Needs action');
  assert.equal(r.reason, 'The run ended without a result');
});

test('board: a live run or running checks are the only In progress', () => {
  assert.equal(boardGroup(s({ state: 'working', runActive: true })), 'In progress');
  assert.equal(boardGroup(s({ state: 'pr_open', checks: 'running' })), 'In progress');
  assert.equal(boardGroup(s({ state: 'awaiting' })), 'Awaiting');
  assert.equal(boardGroup(s({ state: 'backlog' })), 'Needs action');
  assert.equal(boardGroup(s({ state: 'prod_queued' })), 'Going live');
});

test('queued for prod shows why', () => {
  assert.equal(s({ state: 'prod_queued' }).reason, 'Queued to go live, waiting for its batch');
  assert.equal(s({ state: 'prod_queued', runActive: false }).label, 'Queued to go live');
});

test('set and forget: an automatic wait is Awaiting with its reason, never Needs action', () => {
  for (const state of ['preview_ready', 'failed', 'no_changes', 'pr_open']) {
    const r = s({ state, autoWait: 'Carries on by itself when Orchard #314 is live', previewUrl: 'https://p' });
    assert.equal(r.key, 'awaiting', state);
    assert.equal(r.reason, 'Carries on by itself when Orchard #314 is live');
    assert.equal(boardGroup(r), 'Awaiting');
  }
  // A running session still shows as In progress.
  assert.equal(s({ state: 'working', runActive: true, autoWait: 'x' }).key, 'working');
  // Without it, the same task needs the owner.
  assert.equal(boardGroup(s({ state: 'failed' })), 'Needs action');
});

test('a parked task is in Needs action and shows its reason', () => {
  const st = taskStatus({ state: 'backlog', parked: true, backlogReason: 'wait for the real shop' } as Parameters<typeof taskStatus>[0]);
  assert.equal(st.key, 'backlog');
  assert.equal(boardGroup(st), 'Needs action');
  assert.match(st.reason ?? '', /wait for the real shop/);
});

test('nothing visual changed: Ready as soon as checks pass, approve not "try the preview" (#392)', () => {
  const r = s({ state: 'pr_open', needsPreview: false, changeType: 'app', checks: 'passed' });
  assert.equal(r.key, 'ready');
  assert.equal(r.next, 'read the note of what changed, then approve');
  assert.doesNotMatch(r.next, /preview/);
  // not before the checks are green
  assert.equal(s({ needsPreview: false, changeType: 'app', checks: 'running' }).key, 'working');
  // a stale running preview does not hold it
  assert.equal(s({ needsPreview: false, changeType: 'app', checks: 'passed', previewDeploy: 'running' }).key, 'ready');
});

test('queued for prod is not deploying to prod', () => {
  const q = s({ state: 'prod_queued' });
  assert.equal(q.stage, 'Queued to go live');
  assert.equal(q.label, 'Queued to go live');
  assert.equal(q.activity, null);
  assert.equal(s({ state: 'prod_queued', queuedAfter: 339 }).waiting, null);
  assert.equal(s({ state: 'prod_queued', queuedAfter: 339 }).reason, 'Queued to go live, after #339');
  // Merged with a running deploy: Going live.
  assert.equal(merged('deploying').stage, 'Going live');
});

import { makeFailure } from './failure.js';
test('#470: unknown cause offers Find out, a known prod deploy failure offers retry / deploy after, never Send back', () => {
  const base = { state: 'merged', prodState: 'failed', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: 'passed', checksDetail: null, conflicts: false } as const;
  const unknown = taskStatus({ ...base, failure: makeFailure({ step: 'production deploy', error: 'something odd', kind: 'deploy' }, null) });
  assert.equal(unknown.key, 'diagnose');
  assert.deepEqual(unknown.steps, ['find_out']);
  const known = taskStatus({ ...base, failure: makeFailure({ step: 'Push image', error: 'ETIMEDOUT', kind: 'deploy' }, null) });
  assert.equal(known.key, 'redeploy');
  assert.deepEqual(known.steps, ['retry_deploy', 'deploy_after']);
  const code = taskStatus({ ...base, state: 'pr_open', prodState: null, checks: 'failed', failure: makeFailure({ step: 'npm test', error: 'AssertionError', kind: 'checks' }, null) });
  assert.equal(code.key, 'fixing');
  assert.deepEqual(code.steps, ['send_back']);
});

test('#527: a diagnosed failure with an unknown cause offers Send back, with a next step that does not forbid it', () => {
  const base = { state: 'pr_open', prodState: null, runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: 'failed', checksDetail: null, conflicts: false } as const;
  const f = makeFailure({ step: 'Run checks', error: 'something odd', kind: 'checks' }, null);
  assert.equal(f.category, 'unknown');
  assert.equal(taskStatus({ ...base, failure: f }).key, 'diagnose');
  const after = taskStatus({ ...base, failure: { ...f, diagnosed: true } });
  assert.equal(after.key, 'fixing');
  assert.deepEqual(after.steps, ['send_back', 'retry_checks']);
  assert.doesNotMatch(after.next, /do not send it back/);
});

import { cardChips } from './status.js';

test('on staging with the pipeline still running is not waiting for the owner (To staging, not Needs action)', () => {
  const stg: StatusInput = { ...base, state: 'on_staging' };
  const running = taskStatus({ ...stg, checks: 'running' });
  assert.equal(running.key, 'staging');
  assert.equal(running.waiting, null);
  const done = taskStatus({ ...stg, checks: 'passed' });
  assert.equal(done.key, 'staging');
  assert.ok(done.waiting);
});

test('running checks say the deploy waits when approved', () => {
  const s = taskStatus({ ...base, state: 'pr_open', checks: 'running', previewUrl: 'https://p' });
  assert.equal(s.key, 'working');
  assert.equal(s.activity?.key, 'checks');
  assert.match(s.next, /tests running, deploy waits/);
});

test('card chips: where, type and links only; no link, no chip', () => {
  const none = { stage: null, runsOn: null, agentLogUrl: null, actionsUrl: null, kindLabel: null, previewUrl: null, prUrl: null, reviewUrl: null, risk: null };
  assert.deepEqual(cardChips({ ...none, stage: 'coding', runsOn: 'Demo Mac', agentLogUrl: '/run-log?task=1' }).map((c) => c.label), ['Agent: Demo Mac']);
  assert.deepEqual(cardChips({ ...none, stage: 'coding', runsOn: 'Demo Mac', runsOnWaiting: 'Waiting: Demo Mac offline' }).map((c) => c.label), ['Waiting: Demo Mac offline']);
  assert.deepEqual(cardChips({ ...none, stage: 'coding', actionsUrl: 'https://gh/run' }).map((c) => c.label), ['Agent: GitHub']);
  assert.deepEqual(cardChips({ ...none, stage: 'previewing', actionsUrl: 'https://gh/run', kindLabel: 'Preview' }).map((c) => c.label), ['GitHub', 'Preview']);
  // Stages without a run still say where the work happens: GitHub, or the machine by name.
  assert.deepEqual(cardChips({ ...none, stage: 'waiting', kindLabel: 'Review' }).map((c) => c.label), ['GitHub', 'Review']);
  assert.deepEqual(cardChips({ ...none, stage: 'paused', runsOn: 'Demo Mac' }).map((c) => c.label), ['Demo Mac']);
  const rv = cardChips({ ...none, stage: 'waiting', prUrl: 'https://gh/pull/1', previewUrl: 'https://p' });
  assert.deepEqual(rv.map((c) => c.label), ['GitHub', 'Preview', 'Review']);
  assert.equal(cardChips({ ...none, stage: 'waiting', kindLabel: 'Review' })[0]!.href, null);
});

test('#562: a merged task is Going live with "Deploy running" until the deploy reports; a failed deploy is Needs action with the step and run', () => {
  const m = { state: 'merged', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: 'passed', checksDetail: null, conflicts: false } as const;
  const running = taskStatus({ ...m, prodState: 'deploying', prodRunUrl: 'https://github.com/o/r/actions/runs/1' } as never);
  assert.equal(running.stage, 'Going live');
  assert.equal(running.reason, 'Deploy running');
  assert.equal(running.link, 'https://github.com/o/r/actions/runs/1');
  assert.equal(boardGroup(running), 'Going live');
  assert.notEqual(running.key, 'live');
  const failed = taskStatus({ ...m, prodState: 'failed', failure: makeFailure({ step: 'Live (merge to main)', error: 'ETIMEDOUT', kind: 'deploy', runUrl: 'https://github.com/o/r/actions/runs/1' }, null) } as never);
  assert.equal(boardGroup(failed), 'Needs action');
  assert.match(failed.reason ?? '', /^Deploy failed at: Live \(merge to main\)/);
  assert.equal(failed.link, 'https://github.com/o/r/actions/runs/1');
  assert.equal(taskStatus({ ...m, prodState: 'live' } as never).key, 'live');
});

test('OP #579: approved while the full tests run is Checking, then goes live by itself', () => {
  const r = s({ state: 'prod_queued', checks: 'running' });
  assert.equal(r.key, 'queued_prod');
  assert.equal(r.activity?.key, 'checks');
  assert.equal(r.waiting, null);
  assert.match(r.reason ?? '', /Full tests running/);
  // once the tests pass it is a normal queued deploy again
  assert.equal(s({ state: 'prod_queued', checks: 'passed' }).activity, null);
});

test('every card shows its kind flags and a risk level (plan #366 T3)', () => {
  const none = { stage: 'waiting' as const, runsOn: null, agentLogUrl: null, actionsUrl: null, kindLabel: null, previewUrl: null, prUrl: null, reviewUrl: null, risk: null };
  assert.deepEqual(cardChips({ ...none, flags: ['Database', 'Code'], riskLevel: 'High risk' }).map((c) => c.label), ['GitHub', 'Database', 'Code', 'High risk']);
  assert.equal(cardChips({ ...none, riskLevel: 'Low risk', risk: 'Risk 0.80 high' }).find((c) => c.key === 'risk')!.label, 'Risk 0.80 high');
});

test('OP #666: a task whose preview cannot start can be approved only after the owner chose to', () => {
  const stuck = { checks: 'passed' as const, changeType: 'app' as const, codeChanged: true, needsPreview: true, hostNote: 'failed to start on the machine' };
  assert.equal(s(stuck).key, 'nopreview');
  const chosen = s({ ...stuck, approveWithoutPreview: true });
  assert.equal(chosen.key, 'ready');
  assert.equal(s({ ...stuck, approveWithoutPreview: true, checks: 'failed' }).key !== 'ready', true);
});

test('a run queued on an offline machine says so and is never Coding (OP #771)', () => {
  const short = s({ state: 'queued', runActive: true, jobOpen: true, machineOffline: { name: 'Demo Mac', long: false } });
  assert.equal(short.key, 'awaiting');
  assert.equal(short.reason, 'Waiting: Demo Mac is offline');
  assert.equal(short.activity, null);
  const long = s({ state: 'queued', runActive: true, jobOpen: true, machineOffline: { name: 'Demo Mac', long: true } });
  assert.equal(long.key, 'blocked');
  assert.equal(long.waiting, 'Waiting: Demo Mac is offline');
  assert.match(long.next, /Run it on GitHub instead/);
  // Once the machine has started it, there is no queued job on an offline machine and the task is Coding again.
  assert.equal(s({ state: 'working', runActive: true, jobOpen: true, machineOffline: null }).key, 'working');
});
