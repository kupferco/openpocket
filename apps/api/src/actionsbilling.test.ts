import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_WORKFLOW_FILE } from './legacy.js';
const LEGACY_PREFIX = 'Vi' + 'ber';
import { alternatives, billableTotalMs, budgetStatus, classifyRun, cycleOf, estimateCostUsd, parseActionsMinutes, parseBillingUsage, parseBudget, parseTiming, pickSpend, taskFromTitle } from './actionsbilling.js';

test('classifyRun by file, name and trigger', () => {
  assert.equal(classifyRun({ path: '.github/workflows/openpocket.yml' }), 'task');
  assert.equal(classifyRun({ path: `.github/workflows/${LEGACY_WORKFLOW_FILE}` }), 'task');
  assert.equal(classifyRun({ path: '.github/workflows/deploy.yml', name: 'Deploy' }), 'deploy');
  assert.equal(classifyRun({ path: '.github/workflows/preview.yml' }), 'preview');
  assert.equal(classifyRun({ path: '.github/workflows/ci.yml' }), 'check');
  assert.equal(classifyRun({ path: '.github/workflows/x.yml', name: 'x', event: 'pull_request' }), 'check');
  assert.equal(classifyRun({ path: '.github/workflows/x.yml', name: 'x', event: 'schedule' }), 'other');
});

test('taskFromTitle reads the task number, old prefix too', () => {
  assert.equal(taskFromTitle('OpenPocket #12: Fix it'), 12);
  assert.equal(taskFromTitle('OpenPocket #29, #30: batch'), 29);
  assert.equal(taskFromTitle(`${LEGACY_PREFIX} #7: x`), 7);
  assert.equal(taskFromTitle('Merge pull request'), null);
});

test('timing is parsed and priced, junk is null', () => {
  const t = parseTiming({ billable: { UBUNTU: { total_ms: 90_000 }, MACOS: { total_ms: 60_000 } } })!;
  assert.deepEqual(t, { ubuntuMs: 90_000, windowsMs: 0, macosMs: 60_000 });
  assert.equal(billableTotalMs(t), 150_000);
  assert.equal(estimateCostUsd(t), 2 * 0.008 + 1 * 0.08);
  assert.equal(parseTiming(null), null);
  assert.equal(parseTiming({}), null);
});

test('billing usage report: only Actions, per repo, minutes apart from storage', () => {
  const r = parseBillingUsage({ usageItems: [
    { product: 'actions', sku: 'Actions Linux', unitType: 'Minutes', quantity: 100, grossAmount: 0.8, discountAmount: 0.3, netAmount: 0.5, repositoryName: 'app' },
    { product: 'actions', sku: 'Actions Linux', unitType: 'Minutes', quantity: 50, grossAmount: 0.4, discountAmount: 0, netAmount: 0.4, repositoryName: 'pond' },
    { product: 'actions', sku: 'Actions storage', unitType: 'GigabyteHours', quantity: 5, grossAmount: 0.1, discountAmount: 0, netAmount: 0.1 },
    { product: 'copilot', unitType: 'Requests', quantity: 9, grossAmount: 5, netAmount: 5 },
  ] })!;
  assert.equal(r.minutes, 150);
  assert.ok(Math.abs(r.netUsd - 1.0) < 1e-9);
  assert.equal(r.byRepo.app!.minutes, 100);
  assert.equal(r.bySku['Actions storage']!.minutes, 0);
  assert.equal(parseBillingUsage({}), null);
});

test('budget is read from the Actions entry', () => {
  assert.equal(parseBudget({ budgets: [{ budget_product_sku: 'copilot', budget_amount: 5 }, { budget_product_sku: 'actions', budget_amount: 60 }] }), 60);
  assert.equal(parseBudget({ budgets: [] }), null);
  assert.equal(parseBudget(null), null);
});

test('cycle and budget levels, projection and run-out date', () => {
  const now = new Date('2026-11-10T00:00:00Z');
  const c = cycleOf(now);
  assert.equal(c.days, 30);
  assert.equal(c.dayOfCycle, 10);
  const s = budgetStatus(30, 60, now); // $3.33/day * 30 = $100
  assert.equal(s.level, 'warn50');
  assert.equal(s.projectedUsd, 100);
  assert.equal(s.runsOutOn, '2026-11-19');
  assert.equal(budgetStatus(48, 60, now).level, 'warn80');
  assert.equal(budgetStatus(57, 60, now).level, 'warn95');
  assert.equal(budgetStatus(60, 60, now).level, 'over');
  assert.equal(budgetStatus(10, 60, now).runsOutOn, null);
});

test('alternatives mention the shares', () => {
  const a = alternatives({ check: 50, preview: 50 });
  assert.ok(a.some((x) => x.saves.includes('50%')));
});

test('GitHub minutes report: paid minutes at the Linux rate, junk is null', () => {
  const m = parseActionsMinutes({ total_minutes_used: 5000, total_paid_minutes_used: 3000, included_minutes: 2000, minutes_used_breakdown: { UBUNTU: 4000, MACOS: 1000, WINDOWS: 0 } })!;
  assert.equal(m.paidMinutes, 3000);
  assert.equal(m.usdPaid, 24);
  assert.deepEqual(m.byRunner, { UBUNTU: 4000, MACOS: 1000 });
  assert.equal(parseActionsMinutes({}), null);
  assert.equal(parseActionsMinutes(null), null);
});

test('spend source: usage report, then minutes report, then the estimate', () => {
  const billing = parseBillingUsage({ usageItems: [{ product: 'actions', unitType: 'Minutes', quantity: 10, grossAmount: 59, discountAmount: 0, netAmount: 59 }] })!;
  const minutes = parseActionsMinutes({ total_minutes_used: 100, total_paid_minutes_used: 100 })!;
  assert.deepEqual(pickSpend(billing, minutes, 0), { source: 'github', usedUsd: 59 });
  assert.deepEqual(pickSpend(null, minutes, 0), { source: 'github_minutes', usedUsd: 0.8 });
  assert.deepEqual(pickSpend(null, null, 0.13), { source: 'estimate', usedUsd: 0.13 });
});

test('the cycle resets on the 1st of next month (UTC), also across a year', () => {
  assert.equal(cycleOf(new Date('2026-11-22T10:00:00Z')).end.toISOString().slice(0, 10), '2026-12-01');
  assert.equal(cycleOf(new Date('2026-12-31T23:00:00Z')).end.toISOString().slice(0, 10), '2027-01-01');
  assert.equal(cycleOf(new Date('2026-11-22T10:00:00Z')).daysLeft, 8);
});
