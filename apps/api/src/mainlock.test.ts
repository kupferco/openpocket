import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mainMergeBlocker } from './mainlock.js';
import { canApproveIntoFeature } from './releases.js';
import { readyForFeatureReview } from './taskrules.js';
import { readFileSync } from 'node:fs';

describe('main lock (OP #714)', () => {
  it('allows main only from a release branch', () => {
    assert.equal(mainMergeBlocker({ base: 'main', head: 'release/12-x' }, 'main'), null);
    assert.match(mainMergeBlocker({ base: 'main', head: 'feat/plan' }, 'main') ?? '', /only a feature/);
    assert.equal(mainMergeBlocker({ base: 'release/12-x', head: 'feat/plan' }, 'main'), null);
  });
  it('plans and diagnoses are ready for review and need no checks', () => {
    assert.equal(readyForFeatureReview({ statusKey: 'plan' }), true);
    assert.equal(readyForFeatureReview({ statusKey: 'diagnosis' }), true);
    assert.equal(readyForFeatureReview({ statusKey: 'working' }), false);
    const base = { member: { userId: 1, agent: false, role: 'owner', riskLimit: null, kinds: null, legs: null, canOverride: true }, releaseState: 'open', releaseStage: 'building', taskState: 'waiting', taskRunning: false, checksMode: 'full', checks: 'not_run', risk: 0, kind: 'planning', files: ['docs/plans/x.md'], creatorId: 1, projectRiskLimit: 1 } as never as Parameters<typeof canApproveIntoFeature>[0];
    assert.equal(canApproveIntoFeature({ ...base, taskType: 'planning' }).ok, true);
    assert.equal(canApproveIntoFeature({ ...base, taskType: 'diagnosis' }).ok, true);
    assert.equal(canApproveIntoFeature({ ...base, taskType: 'planning', checks: 'failed' }).ok, false);
    assert.equal(canApproveIntoFeature({ ...base, taskType: 'change' }).ok, false);
  });
  it('no task type opens a PR on main or squash-merges into it', () => {
    const svc = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(svc, /taskType !== 'change'\) return project\.defaultBranch/);
    assert.doesNotMatch(svc, /squashMergePull/);
    assert.doesNotMatch(readFileSync(new URL('./github.ts', import.meta.url), 'utf8'), /squashMergePull/);
  });
});
