import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCost, markRepeats, summarize, renderReport } from './actions-usage.mjs';

test('runCost rounds up per OS', () => {
  const c = runCost({ billable: { UBUNTU: { total_ms: 61000 }, MACOS: { total_ms: 1000 } } });
  assert.equal(c.minutes, 3);
  assert.ok(Math.abs(c.usd - (2 * 0.008 + 0.08)) < 1e-9);
  assert.deepEqual(runCost(null), { minutes: 0, usd: 0 });
});

test('markRepeats finds same sha and same tree', () => {
  const base = { repo: 'a/b', workflow: 'ci.yml', conclusion: 'success', minutes: 2, usd: 0.016 };
  const r = markRepeats([
    { ...base, id: 1, sha: 's1', tree: 't1', createdAt: '2026-01-01' },
    { ...base, id: 2, sha: 's1', tree: 't1', createdAt: '2026-01-02' },
    { ...base, id: 3, sha: 's2', tree: 't1', createdAt: '2026-01-03' },
    { ...base, id: 4, sha: 's3', tree: 't2', createdAt: '2026-01-04' },
    { ...base, id: 5, sha: 's3', tree: 't2', createdAt: '2026-01-05', conclusion: 'failure' },
  ]);
  assert.deepEqual(r.map((x) => x.repeat), [null, 'sameSha', 'sameTree', null, null]);
  const rows = summarize(r);
  assert.equal(rows[0].repeatRuns, 2);
  assert.match(renderReport({ rows, days: 30, budget: 60, repos: ['a/b'], generated: 'x', truncated: [] }), /ci\.yml/);
});
