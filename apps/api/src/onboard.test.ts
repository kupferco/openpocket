import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeBlock, hasProdReport, reportActionRepo, reportChecklist, usesReportAction } from './onboard.js';

test('checklist lists both missing report steps', () => {
  assert.equal(reportChecklist([{ path: 'a.yml', text: 'name: x' }]).length, 2);
});
test('checklist flags the shared report action, which public repos cannot use', () => {
  const out = reportChecklist([{ path: 'a.yml', text: 'uses: acme/webapp/.github/actions/report@main' }]);
  assert.equal(out.length, 1);
  assert.ok(out[0]?.includes('inline curl'));
});
test('usesReportAction matches only the action reference', () => {
  assert.equal(usesReportAction('- uses: acme/p/.github/actions/report@main'), true);
  assert.equal(usesReportAction('curl $OPENPOCKET_URL/hooks/deploy'), false);
});
test('the CLAUDE.md report step is inline curl, never the shared action', () => {
  const b = claudeBlock('Owner', 'acme/pocket');
  assert.ok(!b.includes('uses: acme/pocket'));
  assert.ok(!b.includes('actions/report@'));
  assert.ok(b.includes('Report preview to OpenPocket') && b.includes('Report deploy to OpenPocket'));
  assert.ok(b.includes('skipping') && b.includes('|| true'));
});
test('checklist accepts hand-written hooks', () => {
  assert.deepEqual(reportChecklist([{ path: 'a.yml', text: 'curl $OPENPOCKET_URL/hooks/preview; curl $OPENPOCKET_URL/hooks/deploy -d {"env":"prod"}' }]), []);
});
test('CLAUDE.md block documents the contract', () => {
  assert.ok(claudeBlock('Owner', 'acme/pocket').includes('/hooks/deploy') && claudeBlock('Owner', 'acme/pocket').includes('Report deploy to OpenPocket'));
});

test('the report action reference follows the configured repo', () => {
  const a = claudeBlock('Owner', 'acme/pocket');
  const b = claudeBlock('Owner', 'someone-else/fork');
  assert.ok(a.includes('OPENPOCKET_HOOK_SECRET'));
  assert.ok(!a.includes('acme/pocket/.github') && !b.includes('someone-else/fork/.github'));
  assert.ok(!b.includes('acme/pocket'));
});
test('the report action repo must be owner/name', () => {
  assert.throws(() => reportActionRepo(''), /OPENPOCKET_REPO/);
  assert.equal(reportActionRepo('acme/pocket'), 'acme/pocket');
});

test('the workflow syncs with main before the push and embeds the resolver intact', async () => {
  const { WORKFLOW } = await import('./onboard.js');
  const { RESOLVER_SCRIPT } = await import('./resolver-script.js');
  assert.ok(WORKFLOW.indexOf('Sync with main before Ready') > WORKFLOW.indexOf('uses: anthropics/claude-code-action'));
  assert.ok(WORKFLOW.indexOf('Sync with main before Ready') < WORKFLOW.indexOf('name: Push the branch'));
  // The heredoc body, de-indented, is exactly the script.
  const body = WORKFLOW.split("<<'RESOLVER'\n")[1]!.split('\n          RESOLVER')[0]!.replace(/^ {10}/gm, '');
  assert.equal(body.trim(), RESOLVER_SCRIPT.trim());
});

test('the workflow hands unresolved, non-risky conflicts to a focused AI session with limits and checks', async () => {
  const { WORKFLOW } = await import('./onboard.js');
  const w = WORKFLOW;
  assert.ok(w.indexOf('name: Resolve conflicts with AI') > w.indexOf('name: Sync with main before Ready'));
  assert.ok(w.indexOf('name: Check the AI resolution') > w.indexOf('name: Resolve conflicts with AI'));
  assert.ok(w.indexOf('name: Check the AI resolution') < w.indexOf('name: Push the branch'));
  assert.match(w, /grep -c "resolve conflicts with \$BASE"/);   // rounds counted from the branch
  assert.match(w, /"\$ROUNDS" -lt 2/);                          // stop after 2 rounds
  assert.match(w, /\[ "\$RISKY" = false \]/);                   // risky files never go to the AI
  assert.match(w, /not in conflict/);                           // bounded to the conflicted files
  assert.match(w, /git reset --hard "\$PRE"/);                  // dropped on any failure
  assert.match(w, /aiTokens/);                                  // token cost reported
});

test('the CLAUDE.md block carries the drafts rules', async () => {
  const { claudeBlock } = await import('./onboard.js');
  const text = claudeBlock('Owner', 'o/openpocket');
  assert.match(text, /Drafts from sketches/);
  assert.match(text, /Delete the `drafts\/<id>-<slug>\/` folder/);
});

test('the workflow has no extra secret lines by default', async () => {
  const { workflowText, WORKFLOW } = await import('./onboard.js');
  assert.equal(workflowText([]), WORKFLOW);
  assert.ok(!WORKFLOW.includes('SPIKE_'));
});

test('extra secrets are written into the job env, once each, and only there', async () => {
  const { workflowText } = await import('./onboard.js');
  const { jobEnvKeys } = await import('./extrasecrets.js');
  const w = workflowText(['SPIKE_VERCEL_TOKEN', 'SPIKE_NEON_API_KEY']);
  assert.equal(w.split('SPIKE_VERCEL_TOKEN: ${{ secrets.SPIKE_VERCEL_TOKEN }}').length, 2);
  assert.ok(jobEnvKeys(w).includes('SPIKE_NEON_API_KEY'));
  assert.ok(jobEnvKeys(w).includes('BRANCH'));
});

import { workflowText, workflowProblem } from './onboard.js';

test('the rendered task workflow parses as YAML and can be dispatched', () => {
  assert.equal(workflowProblem(workflowText()), null);
  assert.equal(workflowProblem(workflowText(['SOME_SECRET'])), null);
});

test('an invalid or non-dispatchable workflow is refused', () => {
  assert.match(workflowProblem('name: x\non: [push\n  bad: : :') ?? '', /invalid YAML/);
  assert.match(workflowProblem('name: x\non:\n  push:\njobs: {}\n') ?? '', /workflow_dispatch/);
  assert.equal(workflowProblem('name: x\non:\n  workflow_dispatch:\njobs: {}\n'), null);
});
test('a preview-failure report to /hooks/deploy is not a production report (#616)', () => {
  const previewOnly = `jq -n '{repo:$repo, env:"preview", outcome:"failed"}' | curl -X POST "$OPENPOCKET_URL/hooks/deploy"`;
  assert.equal(hasProdReport(previewOnly), false);
  const out = reportChecklist([{ path: 'deploy.yml', text: previewOnly + ' hooks/preview' }]);
  assert.equal(out.length, 1);
  assert.match(out[0]!, /production deploy report/);
  assert.equal(hasProdReport(previewOnly + `\n'{repo:$repo,env:"prod",sha:$sha}' | curl "$OPENPOCKET_URL/hooks/deploy"`), true);
});
