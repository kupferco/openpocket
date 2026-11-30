import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUsage, runIdFromUrl, sumUsage } from './usage.js';
import { WORKFLOW } from './onboard.js';

test('parseUsage keeps missing values null and drops bad or empty entries', () => {
  const u = parseUsage([
    { kind: 'session', inputTokens: 10, outputTokens: 5, costUsd: 0.42, durationMs: 1000, model: 'claude-x' },
    { kind: 'resolve', inputTokens: null },
    { kind: 'nope', inputTokens: 1 },
    { kind: 'session', inputTokens: -5 },
    'junk',
  ]);
  assert.equal(u.length, 1);
  assert.equal(u[0]!.cacheReadTokens, undefined);
  assert.equal(u[0]!.costUsd, 0.42);
});

test('parseUsage never throws on non-lists', () => {
  assert.deepEqual(parseUsage(undefined), []);
  assert.deepEqual(parseUsage({ a: 1 }), []);
  assert.deepEqual(parseUsage([]), []);
});

test('runIdFromUrl', () => {
  assert.equal(runIdFromUrl('https://github.com/o/r/actions/runs/12345'), 12345);
  assert.equal(runIdFromUrl('https://github.com/o/r/actions/runs/12345/job/9'), 12345);
  assert.equal(runIdFromUrl('https://example.com'), null);
});

test('sumUsage treats null as nothing', () => {
  const t = sumUsage(parseUsage([{ kind: 'session', inputTokens: 100, costUsd: 1.5 }, { kind: 'resolve', outputTokens: 20, costUsd: 0.25, durationMs: 500 }]));
  assert.deepEqual(t, { runs: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1.75, durationMs: 500 });
});

test('the workflow reports usage for the session and the resolver', () => {
  assert.match(WORKFLOW, /total_cost_usd/);
  assert.match(WORKFLOW, /usage:\$usage/);
  assert.match(WORKFLOW, /--arg kind session/);
  assert.match(WORKFLOW, /--arg kind resolve/);
});
