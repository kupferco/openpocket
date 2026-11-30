import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { defaultSettings, parseSetting } from './settings.js';
import { describeStaging, pushStagingSync, readStagingStatus, STAGING_SYNC_VAR, syncStagingNow, workflowSyncs, type StagingGitHub } from './stagingsync.js';

const repo = { owner: 'me', name: 'app' };

function fakeGh(over: Partial<StagingGitHub> & { calls?: string[] } = {}): StagingGitHub & { calls: string[] } {
  const calls = over.calls ?? [];
  return {
    calls,
    branchExists: async () => true,
    branchProgress: async () => ({ exists: true, aheadBy: 0 }),
    getVariable: async () => null,
    setVariable: async (_r, n, v) => { calls.push(`set ${n}=${v}`); },
    ensureBranch: async (_r, b, f) => { calls.push(`ensure ${b} from ${f}`); },
    mergeBranch: async (_r, base, head) => { calls.push(`merge ${head} into ${base}`); return { result: 'merged' }; },
    ...over,
  };
}

test('staging sync is on by default and is a plain boolean setting (OP #538)', () => {
  assert.equal(defaultSettings().staging_sync, true);
  assert.equal(parseSetting('staging_sync', false), false);
  assert.equal(parseSetting('staging_sync', 'off'), undefined);
});

test('the workflow syncs unless the variable says off; unset keeps today\'s behaviour', () => {
  assert.equal(workflowSyncs(null), true);
  assert.equal(workflowSyncs(undefined), true);
  assert.equal(workflowSyncs('on'), true);
  assert.equal(workflowSyncs('off'), false);
  assert.equal(workflowSyncs(' OFF '), false);
});

test('deploy.yml syncs staging as steps of deploy (R6): main only, variable off skips, never a job others need', () => {
  type Step = { name?: string; if?: string; 'continue-on-error'?: boolean };
  const wf = parse(readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8')) as { jobs: Record<string, { if?: string; needs?: string | string[]; steps?: Step[] }> };
  assert.equal(wf.jobs['sync-staging'], undefined);
  const steps = (wf.jobs.deploy!.steps ?? []).filter((s) => /staging sync|Merge main into staging/.test(s.name ?? ''));
  assert.equal(steps.length, 2);
  for (const s of steps) {
    // Only after the deploy steps succeeded, on main, and not when the variable says off.
    assert.match(s.if ?? '', /success\(\)/);
    assert.match(s.if ?? '', /github\.ref_name == 'main'/);
    assert.match(s.if ?? '', new RegExp(`vars\\.${STAGING_SYNC_VAR} != 'off'`));
    // A clash must not turn a deployed prod run into a failed one.
    assert.equal(s['continue-on-error'], true);
  }
});

test('status says plainly when staging is out of date', () => {
  const s = describeStaging({ on: false, defaultBranch: 'main', compare: { exists: true, aheadBy: 3 }, variable: 'off' });
  assert.equal(s.state, 'behind');
  assert.equal(s.behindBy, 3);
  assert.equal(s.githubMatches, true);
  assert.match(s.text, /not updated on deploys/);
  assert.match(s.text, /out of date: 3 commits behind main/);
  const one = describeStaging({ on: true, defaultBranch: 'main', compare: { exists: true, aheadBy: 1 }, variable: null });
  assert.match(one.text, /1 commit behind main\./);
  assert.equal(one.githubMatches, true);
  assert.equal(describeStaging({ on: true, defaultBranch: 'main', compare: { exists: true, aheadBy: 0 }, variable: 'on' }).state, 'in_sync');
  assert.equal(describeStaging({ on: true, defaultBranch: 'main', compare: { exists: false, aheadBy: 0 }, variable: 'on' }).state, 'no_branch');
  assert.equal(describeStaging({ on: true, defaultBranch: 'main', compare: null, variable: undefined }).state, 'unknown');
});

test('status flags a GitHub variable that disagrees with the setting', () => {
  const s = describeStaging({ on: false, defaultBranch: 'main', compare: { exists: true, aheadBy: 0 }, variable: null });
  assert.equal(s.githubMatches, false);
  assert.match(s.text, /GitHub still runs the sync/);
  assert.equal(describeStaging({ on: true, defaultBranch: 'main', compare: null, variable: undefined }).githubMatches, null);
});

test('readStagingStatus compares main against staging and survives GitHub errors', async () => {
  let asked = '';
  const gh = fakeGh({ branchProgress: async (_r, base, head) => { asked = `${base}...${head}`; return { exists: true, aheadBy: 2 }; }, getVariable: async () => 'off' });
  const s = await readStagingStatus(gh, repo, 'main', false);
  assert.equal(asked, 'staging...main');
  assert.equal(s.behindBy, 2);
  const broken = fakeGh({ branchExists: async () => { throw new Error('preview'); }, getVariable: async () => { throw new Error('preview'); } });
  assert.equal((await readStagingStatus(broken, repo, 'main', true)).state, 'unknown');
});

test('switching writes the variable; a refusal is a warning, not an error', async () => {
  const gh = fakeGh();
  assert.equal(await pushStagingSync(gh, repo, false), null);
  assert.equal(await pushStagingSync(gh, repo, true), null);
  assert.deepEqual(gh.calls, [`set ${STAGING_SYNC_VAR}=off`, `set ${STAGING_SYNC_VAR}=on`]);
  const refused = fakeGh({ setVariable: async () => { throw new Error('Resource not accessible'); } });
  assert.match((await pushStagingSync(refused, repo, false)) ?? '', /^Saved, but GitHub was not told: Resource not accessible/);
});

test('Sync staging now merges main into staging, or creates it', async () => {
  const gh = fakeGh();
  assert.deepEqual(await syncStagingNow(gh, repo, 'main'), { ok: true, text: "Merged main into staging; staging's deploy starts now." });
  assert.deepEqual(gh.calls, ['merge main into staging']);
  const none = fakeGh({ branchExists: async () => false });
  assert.equal((await syncStagingNow(none, repo, 'main')).ok, true);
  assert.deepEqual(none.calls, ['ensure staging from main']);
  assert.match((await syncStagingNow(fakeGh({ mergeBranch: async () => ({ result: 'nothing' }) }), repo, 'main')).text, /already has everything/);
  const clash = await syncStagingNow(fakeGh({ mergeBranch: async () => ({ result: 'conflict' }) }), repo, 'main');
  assert.equal(clash.ok, false);
  assert.match(clash.text, /clash/);
});
