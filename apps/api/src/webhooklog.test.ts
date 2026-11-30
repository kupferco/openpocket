import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryFacts } from './webhooklog.js';

test('workflow_run carries sha and run id', () => {
  assert.deepEqual(deliveryFacts('workflow_run', { action: 'completed', repository: { full_name: 'k/pond' }, workflow_run: { id: 99, head_sha: 'abc' } }),
    { event: 'workflow_run', action: 'completed', repo: 'k/pond', sha: 'abc', runId: 99 });
});
test('merged pull request logs the merge commit; deployment_status the deployed sha', () => {
  assert.equal(deliveryFacts('pull_request', { repository: { full_name: 'a/b' }, pull_request: { merge_commit_sha: 'm1', head: { sha: 'h1' } } }).sha, 'm1');
  assert.equal(deliveryFacts('deployment_status', { deployment: { sha: 'd1' } }).sha, 'd1');
});
test('an event we know nothing about still has a row', () => {
  assert.deepEqual(deliveryFacts('star', {}), { event: 'star', action: null, repo: null, sha: null, runId: null });
});
