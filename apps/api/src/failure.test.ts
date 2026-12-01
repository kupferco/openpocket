import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, makeFailure, failureLine, failureBrief, failureSpeech } from './failure.js';
import { taskStatus, type StatusInput } from './status.js';
import { deployBody, badFields } from './routes/hooks.js';
import { parseMarker, ownerCommands } from './manual.js';

const base: StatusInput = {
  state: 'pr_open', runActive: false, lastNote: null, summary: null, followups: 0,
  previewUrl: null, checks: 'passed', checksDetail: null, conflicts: false, previewDeploy: 'failed',
};

// What demo-ledger's "Tell OpenPocket how the deploy went" step sends for task #15.
const demoLedger = {
  repo: 'acme/demo-ledger', env: 'preview', sha: '37a3e22c1d4b', branch: 'feat/evidence-uploads',
  outcome: 'needs_manual', plan: null, planHash: null,
  runUrl: 'https://github.com/acme/demo-ledger/actions/runs/123',
  manual: {
    reason: 'demo-ledger-deployer@example-project-123.iam.gserviceaccount.com lacks storage.buckets.get on demo-ledger-evidence-staging',
    action: 'Grant the deploy account access to the evidence bucket.',
    commands: ['gcloud storage buckets add-iam-policy-binding gs://demo-ledger-evidence-staging --member=serviceAccount:demo-ledger-deployer@example-project-123.iam.gserviceaccount.com --role=roles/storage.legacyBucketReader'],
    verify: 'Re-run the preview deploy.',
  },
};

test('the hook accepts task #15\'s needs_manual report', () => {
  const p = deployBody.safeParse(demoLedger);
  assert.ok(p.success, p.success ? '' : badFields(p.error));
  assert.equal(p.data.outcome, 'needs_manual');
  assert.equal(p.data.branch, 'feat/evidence-uploads');
  assert.equal(p.data.manual?.commands.length, 1);
  assert.equal(p.data.log, '');
});

test('too-long manual text is cut and a null manual is fine', () => {
  const p = deployBody.safeParse({ ...demoLedger, manual: { ...demoLedger.manual, reason: 'x'.repeat(900) } });
  assert.ok(p.success && p.data.manual?.reason.length === 500);
  assert.ok(deployBody.safeParse({ ...demoLedger, outcome: 'failed', manual: null }).success);
});

test('a bad report is rejected with the field named', () => {
  const p = deployBody.safeParse({ ...demoLedger, outcome: 'exploded', sha: 'nope' });
  assert.ok(!p.success);
  assert.match(badFields(p.error), /outcome:/);
  assert.match(badFields(p.error), /sha:/);
});

test('categories', () => {
  assert.equal(classify({ error: 'storage.buckets.get permission denied' }), 'owner');
  assert.equal(classify({ error: 'src/a.ts(3,1): error TS2322' }), 'code');
  assert.equal(classify({ error: 'The operation was canceled.' }), 'infra');
  assert.equal(classify({ conflicts: true }), 'conflict');
  assert.equal(classify({ error: 'something odd' }), 'unknown');
  assert.equal(classify({ error: 'x', hasManual: true }), 'owner');
});

test('an owner-action failure shows Do it, never Send back to fix', () => {
  const f = makeFailure({ step: 'Evidence storage', error: 'Permission denied: storage.buckets.get on demo-ledger-evidence-staging', runUrl: 'https://x/runs/1', kind: 'preview' }, null);
  assert.equal(f.category, 'owner');
  const s = taskStatus({ ...base, failure: f });
  assert.equal(s.key, 'manual');
  assert.match(s.reason ?? '', /Permission denied for the deploy account at 'Evidence storage'/);
  assert.ok(!/send it back/.test(s.next));
  assert.equal(s.link, 'https://x/runs/1');
  assert.match(failureSpeech(f), /Run: https:\/\/x\/runs\/1/);
});

test('a code failure says what failed and offers send back', () => {
  const f = makeFailure({ step: 'Run tests', error: '>> TS2322: Type string is not assignable', runUrl: 'https://x/runs/2', kind: 'preview' }, null);
  assert.match(failureLine(f), /^Code bug\. Failed at 'Run tests': TS2322/);
  const s = taskStatus({ ...base, failure: f });
  assert.equal(s.key, 'fixing');
  assert.match(s.next, /send it back to fix/);
});

test('the same failure again after a no-change follow-up is flagged', () => {
  const first = makeFailure({ step: 'Build', error: 'TS2322 in a.ts line 12', runUrl: 'https://x/runs/3', kind: 'preview' }, null);
  assert.equal(first.repeat, false);
  // Same run read again is not a repeat.
  assert.equal(makeFailure({ step: 'Build', error: 'TS2322 in a.ts line 12', runUrl: 'https://x/runs/3', kind: 'preview' }, first).repeat, false);
  // A follow-up that changed nothing, then the same step and error on a new run.
  const again = makeFailure({ step: 'Build', error: 'TS2322 in a.ts line 14', runUrl: 'https://x/runs/4', kind: 'preview' }, { ...first, noChange: true });
  assert.equal(again.repeat, true);
  const s = taskStatus({ ...base, failure: again });
  assert.equal(s.key, 'fixing');
  assert.match(s.reason ?? '', /^Same failure again, sending it back won't help/);
  assert.match(s.next, /won't help|changes nothing/);
  // A different error is not a repeat.
  assert.equal(makeFailure({ step: 'Build', error: 'Cannot find module x', runUrl: 'https://x/runs/5', kind: 'preview' }, { ...first, noChange: true }).repeat, false);
});

test('follow-up briefs carry the failing step and error', () => {
  const f = makeFailure({ step: 'Build', error: 'TS2322 in a.ts', runUrl: 'https://x/runs/3', kind: 'preview' }, null);
  const b = failureBrief(f);
  assert.match(b, /Step: Build/);
  assert.match(b, /TS2322 in a\.ts/);
  assert.match(b, /https:\/\/x\/runs\/3/);
  assert.equal(failureBrief(null), '');
  assert.equal(failureBrief(makeFailure({ error: 'permission denied', kind: 'preview' }, null)), '');
});

test('the marker format still parses', () => {
  assert.equal(parseMarker('::openpocket-manual::{"reason":"r","commands":["a"]}')?.commands?.[0], 'a');
});

test('ownerCommands reads the commands under "Owner, once per project:"', () => {
  const log = [
    '2026-11-10T10:00:00.1Z Evidence storage failed',
    '2026-11-10T10:00:01.1Z Owner, once per project:',
    '2026-11-10T10:00:02.1Z   gcloud storage buckets add-iam-policy-binding gs://demo-ledger-evidence-staging \\',
    '2026-11-10T10:00:03.1Z     --member=serviceAccount:demo-ledger-deployer@example-project-123.iam.gserviceaccount.com \\',
    '2026-11-10T10:00:04.1Z     --role=roles/storage.admin',
    '2026-11-10T10:00:05.1Z ##[error]Process completed with exit code 1.',
  ].join('\n');
  const c = ownerCommands(log);
  assert.equal(c.length, 1);
  assert.match(c[0]!, /^gcloud storage buckets add-iam-policy-binding/);
  assert.match(c[0]!, /--role=roles\/storage\.admin/);
  assert.deepEqual(ownerCommands('all fine'), []);
});

test('manual text fields accept an array of strings (task #15, verify as an array)', () => {
  const p = deployBody.safeParse({
    ...demoLedger,
    manual: { ...demoLedger.manual, verify: ['gcloud storage buckets describe gs://demo-ledger-evidence-staging', 'Re-run the preview deploy.'], prerequisites: 'gcloud auth login', action: ['Grant access.', 'Then re-run.'] },
  });
  assert.ok(p.success, p.success ? '' : badFields(p.error));
  assert.equal(p.data.manual?.verify, 'gcloud storage buckets describe gs://demo-ledger-evidence-staging\nRe-run the preview deploy.');
  assert.equal(p.data.manual?.action, 'Grant access.\nThen re-run.');
  assert.deepEqual(p.data.manual?.prerequisites, ['gcloud auth login']);
  assert.equal(p.data.manual?.commands.length, 1);
});

test('a genuinely invalid manual field is a 400 naming the field', () => {
  const p = deployBody.safeParse({ ...demoLedger, manual: { ...demoLedger.manual, verify: { a: 1 } } });
  assert.ok(!p.success);
  assert.match(badFields(p.error), /manual\.verify: Expected string or array/);
});

test('the marker line accepts arrays too', () => {
  const m = parseMarker('::openpocket-manual::{"reason":"r","verify":["a","b"],"commands":"gcloud x"}');
  assert.equal(m?.verify, 'a\nb');
  assert.deepEqual(m?.commands, ['gcloud x']);
});

test('explains common failures in a plain sentence and suggests a re-run for hiccups', async () => {
  const { explainFailure, makeFailure, failureLine, failureNext } = await import('./failure.js');
  const t = explainFailure({ step: 'Install Playwright', conclusion: 'timed_out', seconds: 900 })!;
  assert.equal(t.reason, "Timed out after 15 minutes at 'Install Playwright', probably temporary, re-run it");
  assert.ok(t.rerun);
  const apt = explainFailure({ step: 'Install deps', error: 'E: Failed to fetch http://archive.ubuntu.com/ubuntu/pool/x.deb\nProcess completed with exit code 100.' })!;
  assert.match(apt.reason, /Ubuntu packages \(apt exit code 100\), probably temporary, re-run it/);
  assert.match(explainFailure({ step: 'Deploy', error: 'ERROR: Permission denied on resource' })!.reason, /^Permission denied for the deploy account/);
  assert.equal(explainFailure({ conflicts: true })!.reason, 'Merge conflict with main');
  assert.equal(explainFailure({ step: 'Test', error: 'expected 1 to equal 2' }), null);
  const f = makeFailure({ step: 'Install Playwright', conclusion: 'timed_out', seconds: 900, kind: 'deploy', runUrl: 'u' }, null);
  assert.equal(f.category, 'infra');
  assert.match(failureLine(f), /Timed out after 15 minutes/);
  assert.match(failureNext(f), /rerun_failed_checks/);
});

import { failureResolved } from './failure.js';
import { summarizeRuns } from './github.js';

test('a green re-run clears an old checks failure by itself', () => {
  const f = { kind: 'checks' as const };
  assert.equal(failureResolved({ failure: f, checks: 'passed', previewDeploy: null }), true);
  assert.equal(failureResolved({ failure: f, checks: 'passed', previewDeploy: 'success' }), true);
  assert.equal(failureResolved({ failure: f, checks: 'running', previewDeploy: null }), false);
  assert.equal(failureResolved({ failure: f, checks: 'failed', previewDeploy: null }), false);
  assert.equal(failureResolved({ failure: f, checks: 'passed', previewDeploy: 'failed' }), false);
  assert.equal(failureResolved({ failure: { kind: 'deploy' }, checks: 'passed' }), false);
  assert.equal(failureResolved({ failure: null, checks: 'passed' }), false);
});

test('a re-run of the same workflow run that goes green is no longer failed', () => {
  const failed = summarizeRuns([{ id: 1, name: 'CI', event: 'pull_request', status: 'completed', conclusion: 'failure', created_at: '2026-01-01T10:00:00Z' }]);
  assert.deepEqual(failed.failed, ['CI']);
  const rerunning = summarizeRuns([{ id: 1, name: 'CI', event: 'pull_request', status: 'in_progress', conclusion: null, created_at: '2026-01-01T10:00:00Z' }]);
  assert.deepEqual(rerunning.pending, ['CI']);
  const green = summarizeRuns([{ id: 1, name: 'CI', event: 'pull_request', status: 'completed', conclusion: 'success', created_at: '2026-01-01T10:00:00Z' }]);
  assert.equal(green.failed.length + green.pending.length, 0);
});

test('plain reasons for code, git and database failures', async () => {
  const { explainFailure } = await import('./failure.js');
  assert.match(explainFailure({ step: 'Run checks', error: 'npm ERR! Test failed' })!.reason, /^Tests failed|npm test failed/);
  assert.match(explainFailure({ step: 'Push', error: '! [rejected] main -> main (non-fast-forward)\nerror: failed to push; Process completed with exit code 128.' })!.reason, /^Git push rejected \(exit code 128\)/);
  assert.equal(explainFailure({ step: 'Deploy', error: 'Waiting for database change' })!.reason, 'Database change needs approval');
  assert.equal(explainFailure({ step: 'Deploy', error: 'Process completed with exit code 2.' })!.reason, "'Deploy' failed (exit code 2)");
});

import { planRerun, type CheckRun } from './github.js';
const cr = (o: Partial<CheckRun>): CheckRun => ({ id: 1, name: 'CI', status: 'completed', conclusion: 'success', url: 'u', createdAt: '2026-01-01T10:00:00Z', ...o });

test('planRerun: a failed run is re-run', () => {
  const p = planRerun([cr({ id: 5, conclusion: 'failure' })]);
  assert.equal(p.action, 'rerun');
  if (p.action === 'rerun') assert.equal(p.run.id, 5);
});
test('planRerun: a cancelled run is re-run', () => {
  const p = planRerun([cr({ id: 6, conclusion: 'cancelled' })]);
  assert.equal(p.action, 'rerun');
});
test('planRerun: a passing run is refused', () => {
  const p = planRerun([cr({ id: 1, conclusion: 'failure', createdAt: '2026-01-01T09:00:00Z' }), cr({ id: 2 })]);
  assert.deepEqual([p.action, p.action === 'refuse' && p.reason], ['refuse', 'passing']);
});
test('planRerun: a running run is refused', () => {
  const p = planRerun([cr({ id: 1, conclusion: 'failure' }), cr({ id: 2, name: 'Deploy', status: 'in_progress', conclusion: null })]);
  assert.deepEqual([p.action, p.action === 'refuse' && p.reason], ['refuse', 'running']);
});

test('makeFailure drops colour codes and echoed shell lines, leaving a plain failure line', async () => {
  const { makeFailure, failureLine, plainError } = await import('./failure.js');
  const bad = '[36;1melif [ "" = reused ] || [ "" = docs ] || [ "failure" = success ]; then [0m';
  assert.equal(plainError(bad), '');
  assert.equal(plainError('\u001b[31mTimeout waiting for #root\u001b[0m'), 'Timeout waiting for #root');
  const f = makeFailure({ step: 'Run npm run ui:check', error: bad, runUrl: 'https://x/runs/1', kind: 'checks' }, null);
  assert.equal(f.error, '');
  assert.doesNotMatch(failureLine(f), /elif|\[36|\u001b/);
  assert.match(failureLine(f), /Failed at 'Run npm run ui:check'/);
});

import { DUPLICATE_CANCELLED, explainFailure } from './failure.js';
test('a cancelled duplicate with a passed sibling says so and is not a re-run', () => {
  assert.deepEqual(explainFailure({ cancelled: true, siblingPassed: true }), { reason: DUPLICATE_CANCELLED, rerun: false });
  assert.equal(explainFailure({ cancelled: true, step: 'Checks' })?.rerun, true);
});
