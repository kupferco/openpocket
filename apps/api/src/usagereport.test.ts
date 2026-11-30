import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtTokens, fmtUsd, startOfWeek, totalTokens, usageSentence } from './usagereport.js';

const row = { runs: 41, inputTokens: 1_000_000, outputTokens: 500_000, cacheReadTokens: 16_000_000, cacheWriteTokens: 500_000, costUsd: 18.2, durationMs: 0 };

test('leads with one plain sentence', () => {
    assert.equal(usageSentence('This month', row, 0), 'This month the agents used about 18.0M tokens over 41 runs, about $18.20 at API prices; nothing is running now.');
    assert.ok(usageSentence('Today', { ...row, runs: 0 }, 2).includes('no recorded runs; 2 agents are running now'));
});
test('formats and sums', () => {
    assert.equal(totalTokens(row), 18_000_000);
    assert.equal(fmtTokens(1500), '2k');
    assert.equal(fmtUsd(142.4), '$142');
});
test('weeks start on Monday (UTC)', () => {
    assert.equal(startOfWeek(new Date('2026-11-19T10:00:00Z')).toISOString(), '2026-11-16T00:00:00.000Z');
});