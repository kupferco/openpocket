// OP #759 (3): a failed check job cancels the other check jobs of its run, and the run is read as Failed with the real job.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { failedJobName, conclusionFromJobs, summarizeRuns, failedRunIds } from './github.js';

const root = new URL('../../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');

/** The text of one job of a workflow file (from `  name:` to the next job). */
function jobText(yml: string, job: string): string {
  const m = yml.match(new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|\\n*$)`));
  assert.ok(m, `job ${job} exists`);
  return m![1]!;
}

test('every parallel check job stops the others when it fails, and may cancel the run', () => {
  const deploy = read('.github/workflows/deploy.yml');
  const template = read('templates/deploy-cloudrun.yml');
  for (const [yml, jobs] of [[deploy, ['unit', 'browser']], [template, ['check']]] as const) {
    for (const j of jobs) {
      const t = jobText(yml, j);
      assert.match(t, /actions: write/, `${j} may cancel the run`);
      assert.match(t, /- name: Stop the other checks[^\n]*\n\s+if: failure\(\)[\s\S]*gh run cancel "\$\{\{ github\.run_id \}\}"/, `${j} cancels the run when it failed`);
    }
  }
});

test('the other jobs are not cancelled when everything passes (the step only runs on failure)', () => {
  for (const f of ['.github/workflows/deploy.yml', 'templates/deploy-cloudrun.yml']) {
    for (const m of read(f).matchAll(/gh run cancel/g)) {
      const before = read(f).slice(Math.max(0, m.index! - 260), m.index);
      assert.match(before, /if: failure\(\)/);
    }
  }
});

test('a cancelled run with a failed job is a failure; a plain cancelled run stays cancelled', () => {
  assert.equal(conclusionFromJobs('cancelled', [{ conclusion: 'failure' }, { conclusion: 'cancelled' }]), 'failure');
  assert.equal(conclusionFromJobs('cancelled', [{ conclusion: 'cancelled' }, { conclusion: 'failure' }]), 'failure');
  assert.equal(conclusionFromJobs('cancelled', [{ conclusion: 'cancelled' }, { conclusion: 'skipped' }]), 'cancelled');
  assert.equal(conclusionFromJobs('success', [{ conclusion: 'failure' }]), 'success');
});

test('a run settled as failed is reported Failed (not cancelled) by the checks summary and the re-run list', () => {
  const run = { id: 7, name: 'Deploy', path: '.github/workflows/deploy.yml', status: 'completed', created_at: '2026-12-06T10:00:00Z' };
  const jobs = [{ conclusion: 'cancelled' }, { conclusion: 'failure' }];
  const settled = { ...run, conclusion: conclusionFromJobs('cancelled', jobs) };
  const s = summarizeRuns([settled]);
  assert.equal(s.deploy, 'failed');
  assert.deepEqual(s.failed, ['Deploy']);
  assert.equal(s.cancelledRunId, null);
  assert.deepEqual(failedRunIds([settled]), [7]);
  // unsettled it would have been a cancelled run, which is what this change prevents
  assert.equal(summarizeRuns([{ ...run, conclusion: 'cancelled' }]).deploy, 'cancelled');
});

test('the failing job is named on the board, not the run', () => {
  const jobs = [{ name: 'browser', conclusion: 'cancelled' }, { name: 'unit tests', conclusion: 'failure' }];
  assert.equal(failedJobName(jobs), 'unit tests');
  const run = { id: 7, name: 'Deploy', path: '.github/workflows/deploy.yml', status: 'completed', created_at: '2026-12-06T10:00:00Z' };
  assert.deepEqual(summarizeRuns([{ ...run, conclusion: 'failure', failedJob: 'unit tests' }]).failed, ['unit tests']);
});
