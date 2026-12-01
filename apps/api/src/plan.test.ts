import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnDeps, spawnTitle, applyAnswer, parseQuestions, parseSuggestedTasks, planProgress, planPathFor, planHeader, planningRules } from './plan.js';

const DOC = `# Plan

## Goal
Something.

## Open questions
### Q1. Which database?
Context: Neon is already used.
Assumed: Postgres
Answer: _open_

### Q2: Who can see it?
Assumed: Only the owner
Answer: Everyone

### Q3. Naming
Assumed: foo

## Suggested tasks
1. Schema: add the tables
2. **UI**: build the screen (after 1)
`;

test('parses questions, defaults and answers', () => {
  const qs = parseQuestions(DOC);
  assert.equal(qs.length, 3);
  assert.deepEqual(qs.map((q) => q.id), ['Q1', 'Q2', 'Q3']);
  assert.equal(qs[0]!.assumed, 'Postgres');
  assert.equal(qs[0]!.answer, null);
  assert.equal(qs[0]!.context, 'Neon is already used.');
  assert.equal(qs[1]!.answer, 'Everyone');
  assert.deepEqual(planProgress(qs), { answered: 1, total: 3, done: false });
});

test('applyAnswer replaces or inserts the Answer line', () => {
  const a = applyAnswer(DOC, 'Q1', 'Postgres')!;
  assert.match(a, /### Q1[\s\S]*Answer: Postgres/);
  const b = applyAnswer(a, 'q3', 'bar\nbaz')!;
  assert.match(b, /Assumed: foo\nAnswer: bar baz\n/);
  assert.deepEqual(planProgress(parseQuestions(b)), { answered: 3, total: 3, done: true });
  assert.equal(applyAnswer(DOC, 'Q9', 'x'), null);
  assert.equal(applyAnswer(DOC, 'Q1', '  '), null);
  // Nothing outside the question blocks changes.
  assert.ok(b.includes('## Suggested tasks\n1. Schema'));
});

test('ignores questions outside the Open questions section and in fences', () => {
  assert.deepEqual(parseQuestions('## Notes\n### Q1. no\n'), []);
  assert.deepEqual(parseQuestions('## Open questions\n```\n### Q1. no\n```\n'), []);
});

test('suggested tasks keep order and dependencies', () => {
  assert.deepEqual(parseSuggestedTasks(DOC), [
    { title: 'Schema', brief: 'add the tables', after: null },
    { title: 'UI', brief: 'build the screen', after: 1 },
  ]);
});

test('plan path is a folder named by task number and branch', () => {
  assert.equal(planPathFor(246, 'feat/planning-tasks'), 'docs/plans/246-planning-tasks/plan.md');
  assert.equal(planPathFor(7, 'feat/a b/c'), 'docs/plans/7-a-b-c/plan.md');
});

test('plan header has number, title, date and link; rules carry it', () => {
  const h = planHeader({ id: 246, title: 'Auth plan' }, 'https://x/tasks/246', '2026-11-17');
  assert.match(h, /Task: #246/);
  assert.match(h, /Date: 2026-11-17/);
  assert.match(h, /Link: https:\/\/x\/tasks\/246/);
  assert.match(planHeader({ id: 246, title: 'A' }, 'https://host.example/?task=246', '2026-11-17'), /Link: \/\?task=246/);
  const rules = planningRules('docs/plans/246-auth/plan.md', h);
  assert.match(rules, /docs\/plans\/246-auth\/plan\.md/);
  assert.match(rules, /Task: #246/);
});

test('the demo plan document parses to the seeded progress', async () => {
  const { demoPlan } = await import('./seed.js');
  const qs = parseQuestions(demoPlan('Demo', 4, 15));
  assert.equal(qs.length, 15);
  assert.deepEqual(planProgress(qs), { answered: 4, total: 15, done: false });
  assert.equal(qs[5]!.assumed, 'Keep it simple: option 6A');
});

import { briefWithAnswers, relevantAnswers } from './plan.js';

const ANSWERED = `## Open questions
### Q1. How should the type be decided?
Assumed: a keyword heuristic
Answer: use an AI model call, not a keyword heuristic

### Q2. Which database?
Assumed: Postgres
Answer: Postgres
`;

test('an answer that contradicts the split is quoted in the brief', () => {
  const qs = parseQuestions(ANSWERED);
  const item = { title: 'Classifier', brief: 'Classify with a keyword heuristic' };
  const b = briefWithAnswers(item.brief, item, qs);
  assert.match(b, /Answer: use an AI model call, not a keyword heuristic \(not the assumed "a keyword heuristic"\)/);
  assert.match(b, /follow the answer/);
  assert.ok(b.indexOf('AI model call') < b.indexOf('Classify with a keyword heuristic'));
  assert.doesNotMatch(b, /Which database/);
});

test('answers equal to the assumption are left out unless related', () => {
  const qs = parseQuestions(ANSWERED);
  assert.deepEqual(relevantAnswers({ title: 'UI', brief: 'Build the screen' }, qs).map((q) => q.id), ['Q1']);
  assert.deepEqual(relevantAnswers({ title: 'Schema', brief: 'Tables in the database' }, qs).map((q) => q.id), ['Q1', 'Q2']);
  assert.equal(briefWithAnswers('x', { title: 'x', brief: 'x' }, []), 'x');
});

test('reads "(after N)" before the colon and strips it from the title', () => {
  const doc = '## Suggested tasks\n1. Schema: add the tables\n2. UI (after 1): the screen\n3. Docs (after #1, 2): write it up\n4. Extra: standalone\n';
  assert.deepEqual(parseSuggestedTasks(doc).map((t) => [t.title, t.after]), [['Schema', null], ['UI', 1], ['Docs', 2], ['Extra', null]]);
  assert.equal(parseSuggestedTasks(doc)[1]!.brief, 'the screen');
});

test('tasks from a plan wait for their earlier tasks, only independent ones start at once', () => {
  const items = parseSuggestedTasks('## Suggested tasks\n1. A: a\n2. B (after 1): b\n3. C (after 2): c\n');
  const ids: number[] = [];
  const made = items.map((it, i) => { const t = { title: spawnTitle(it.title, it.after), deps: spawnDeps(it.after, ids) }; ids.push(255 + i); return t; });
  assert.deepEqual(made.map((m) => m.deps), [[], [{ task_id: 255, criterion: 'after_live' }], [{ task_id: 256, criterion: 'after_live' }]]);
  assert.equal(spawnTitle('B (after 1)', 1), 'B');
  assert.equal(spawnTitle('B', null), 'B');
});

test('autopilot may only auto-answer questions labelled technical', async () => {
  const { canAutoAnswer } = await import('./plan.js');
  const qs = parseQuestions('## Open questions\n### Q1. Which lib?\nType: technical\nAnswer: _open_\n### Q2. Price?\nType: business\nAnswer: _open_\n### Q3. Unlabelled?\nAnswer: _open_\n');
  assert.deepEqual(qs.map(canAutoAnswer), [true, false, false]);
});

test('planning rules tell the session to split workflow and visual changes into two tasks', () => {
  const r = planningRules('docs/plans/1-x/plan.md');
  assert.match(r, /Never put a workflow or pipeline change/);
  assert.match(r, /Split them into two tasks/);
});

test('a suggested task that mixes a workflow change with a visual one becomes two (plan #366 T4)', async () => {
  const { splitMixedTasks, parseSuggestedTasks } = await import('./plan.js');
  const out = splitMixedTasks([
    { title: 'Add data model', brief: 'Add the table', after: null },
    { title: 'Faster CI and a new button style', brief: 'Cache the pipeline; restyle the buttons', after: 1 },
    { title: 'Docs', brief: 'Write docs', after: 2 },
  ]);
  assert.equal(out.length, 4);
  assert.match(out[1]!.title, /workflow part/);
  assert.match(out[2]!.title, /visual part/);
  assert.equal(out[1]!.after, 1);
  assert.equal(out[2]!.after, 2);
  assert.equal(out[3]!.after, 3);
  const parsed = parseSuggestedTasks('## Suggested tasks\n1. Edit the deploy workflow and the page layout: both\n2. Docs: words (after 1)\n');
  assert.equal(parsed.length, 3);
  assert.equal(parsed[2]!.after, 2);
});
