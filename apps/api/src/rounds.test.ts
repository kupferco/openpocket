import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillRounds, roundsQuery } from './repos/rounds.js';
import { TASKS, roundsFor } from './seed.js';

const base = {
  summary: 'Did it', lastNote: null, runUrl: 'https://example.com/run', checks: 'passed', previewUrl: 'https://example.com/p',
  createdAt: new Date('2026-01-01T10:00:00Z'), updatedAt: new Date('2026-01-03T10:00:00Z'),
};

test('backfill: the brief and each dated follow-up become rounds, the summary goes on the last', () => {
  const plan = 'First brief\n\n## Follow-up 2026-01-02 09:30\n\nMake it blue\n\n## Follow-up 2026-01-02 15:00\n\nAnd round';
  const r = backfillRounds({ ...base, state: 'preview_ready', plan });
  assert.deepEqual(r.map((x) => x.kind), ['start', 'followup', 'followup']);
  assert.deepEqual(r.map((x) => x.brief), ['First brief', 'Make it blue', 'And round']);
  assert.equal(r[0]!.summary, null);
  assert.equal(r[2]!.summary, 'Did it');
  assert.equal(r[1]!.startedAt.toISOString(), '2026-01-02T09:30:00.000Z');
});

test('backfill: how the task ended becomes a row', () => {
  assert.equal(backfillRounds({ ...base, state: 'merged', plan: 'x' }).at(-1)!.kind, 'prod');
  assert.equal(backfillRounds({ ...base, state: 'on_staging', plan: 'x' }).at(-1)!.kind, 'staging');
  assert.equal(backfillRounds({ ...base, state: 'closed', plan: 'x' }).at(-1)!.kind, 'close');
  const failed = backfillRounds({ ...base, state: 'failed', plan: 'x', lastNote: 'Tests broke\nmore' });
  assert.equal(failed[0]!.outcome, 'failed');
  assert.equal(failed[0]!.detail, 'Tests broke');
  assert.equal(backfillRounds({ ...base, state: 'working', plan: 'x' })[0]!.outcome, 'running');
});

test('rounds query: filters are parameters, search matches a task number', () => {
  const { sql, params } = roundsQuery({ projectId: 2, taskId: 13, q: '#13', before: 99, limit: 10 });
  assert.match(sql, /t\.project_id = \$1/);
  assert.match(sql, /r\.task_id = \$2/);
  assert.match(sql, /\(r\.started_at, r\.id\) < \(SELECT started_at, id FROM task_rounds WHERE id = \$3\)/);
  assert.match(sql, /ORDER BY r\.started_at DESC, r\.id DESC/);
  assert.deepEqual(params, [2, 13, 99, '%13%', 13, 10]);
  assert.doesNotMatch(sql, /13/);
});

test('rounds query: search text is escaped for LIKE', () => {
  assert.equal(roundsQuery({ q: '50%_x' }).params[0], '%50\\%\\_x%');
});

test('the seed has a task with 7 rounds and a failed round followed by a fixed one', () => {
  assert.ok(TASKS.some((t) => roundsFor(t).length === 7));
  const fixed = TASKS.some((t) => {
    const r = roundsFor(t);
    return r.some((x, i) => x.outcome === 'failed' && r[i + 1]?.outcome === 'done');
  });
  assert.ok(fixed);
  assert.ok(TASKS.filter((t) => roundsFor(t).length > 1).length >= 4);
});

test('rounds are newest first by their own time, not grouped by task', () => {
  const { sql } = roundsQuery({});
  assert.match(sql, /ORDER BY r\.started_at DESC, r\.id DESC/);
  assert.doesNotMatch(sql, /ORDER BY r\.task_id/);
});
