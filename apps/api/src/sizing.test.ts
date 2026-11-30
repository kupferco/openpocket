import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateEffort, extractPaths, actualEffort, levelOf } from './effort.js';
import { sizePlan, chains, offerText, DEFAULT_SIZING, sizingFrom, type SizingItem } from './sizing.js';
import { bigBrief } from './bigbrief.js';
import { defaultSettings } from './settings.js';

const small = (n: number, after: number | null, file = 'apps/api/src/service.ts'): SizingItem => ({ title: `Step ${n}`, brief: `Tweak \`${file}\` a little.`, after });
const chain = (n: number, file?: string) => Array.from({ length: n }, (_, i) => small(i + 1, i === 0 ? null : i, file));

test('paths are extracted once, in order', () => {
  assert.deepEqual(extractPaths('Edit `apps/api/src/a.ts` and apps/web/src/b.tsx, then apps/api/src/a.ts. See https://x.com/a/b'), ['apps/api/src/a.ts', 'apps/web/src/b.tsx']);
});

test('effort grows with files, steps and size; levels split at 35 and 65', () => {
  const a = estimateEffort({ title: 't', brief: 'Fix `a/b.ts`.' });
  const b = estimateEffort({ title: 't', brief: ['- one a/b.ts', '- two c/d.ts', '- three e/f.ts', '- four g/h.ts', '- five i/j.ts'].join('\n') });
  assert.ok(b.score > a.score);
  assert.equal(levelOf(35), 'low'); assert.equal(levelOf(36), 'medium'); assert.equal(levelOf(66), 'high');
  assert.ok(a.score >= 0 && b.score <= 100);
});

test('actual effort comes from diff, run time and tokens', () => {
  const small = actualEffort({ files: 1, lines: 20, minutes: 3, tokens: 50_000 });
  const big = actualEffort({ files: 30, lines: 2000, minutes: 90, tokens: 4_000_000 });
  assert.equal(small.level, 'low'); assert.equal(big.level, 'high'); assert.equal(big.score, 100);
});

test('chains: longest path and connected components', () => {
  const c = chains([small(1, null), small(2, 1), small(3, 2), small(4, null)]);
  assert.equal(c.longest, 3);
  assert.deepEqual(c.components, [[0, 1, 2], [3]]);
});

test('a chain of several small tasks is offered, even when all files are new', () => {
  const items = chain(4).map((it, i) => ({ ...it, brief: `Create \`docs/new/file${i}.md\`.` }));
  const z = sizePlan(items);
  assert.equal(z.offer, true);
  assert.equal(z.recommended, 'one_task');
  assert.equal(z.sharedFiles.length, 0);
});

test('independent small tasks and short chains are not offered', () => {
  assert.equal(sizePlan([small(1, null), small(2, null), small(3, null), small(4, null)]).offer, false);
  assert.equal(sizePlan(chain(2)).offer, false);
});

test('a chain of big tasks is not offered: effort, not count, decides', () => {
  const heavy = (n: number, after: number | null): SizingItem => ({ title: `H${n}`, brief: Array.from({ length: 12 }, (_, k) => `- change apps/x/f${n}${k}.ts`).join('\n'), after });
  assert.equal(sizePlan([heavy(1, null), heavy(2, 1), heavy(3, 2), heavy(4, 3)]).offer, false);
});

test('convenient prefers one big task, long plans milestones; strict never recommends one_task', () => {
  assert.equal(sizePlan(chain(5)).recommended, 'one_task');
  const long = sizePlan(chain(12));
  assert.equal(long.recommended, 'milestones');
  assert.ok(long.milestones.length >= 2);
  for (const m of long.milestones) assert.ok(m.steps.length >= 4 && m.steps.length <= 8, m.steps.join());
  assert.deepEqual(long.milestones.flatMap((m) => m.steps), Array.from({ length: 12 }, (_, i) => i + 1));
  const strict = sizePlan(chain(5), { ...DEFAULT_SIZING, reviewStrict: true });
  assert.notEqual(strict.recommended, 'one_task');
  assert.ok(strict.reasons.some((r) => r.includes('strict')));
});

test('a database and a workflow item are not put in one task', () => {
  const items = chain(5);
  items[1] = { ...items[1]!, brief: 'Change apps/api/src/schema.sql, add a table.' };
  items[2] = { ...items[2]!, brief: 'Edit .github/workflows/deploy.yml.' };
  assert.notEqual(sizePlan(items).recommended, 'one_task');
});

test('settings defaults feed the sizing and a plan over the cap becomes milestones', () => {
  const s = sizingFrom(defaultSettings());
  assert.deepEqual(s, DEFAULT_SIZING);
  assert.equal(sizePlan(chain(6), { ...s, maxBigSteps: 5, milestoneMax: 12 }).recommended, 'milestones');
});

test('the offer explains both sides plainly and names the recommendation', () => {
  const z = sizePlan(chain(5));
  const t = offerText(z, 5);
  assert.match(t, /recommend one big task/);
  assert.match(t, /review it at the end/);
  assert.match(t, /see and approve every step/);
  assert.match(t, /mode one_task/); assert.match(t, /mode milestones/); assert.match(t, /mode chain/);
});

test('the big brief carries the steps, the protocol and the plan', () => {
  const items = chain(3);
  const b = bigBrief({ taskId: 7, planTitle: 'P', planPath: 'docs/plans/7-p/plan.md', planText: 'PLAN BODY', title: 'Big', total: 3, maxMinutes: 300, steps: items.map((item, i) => ({ n: i + 1, item, brief: item.brief })) });
  assert.match(b, /### Step 1: Step 1/); assert.match(b, /### Step 3: Step 3/);
  assert.match(b, /OpenPocket-Step-Done: <n>\/3/);
  assert.match(b, /docs\/plans\/7-p\/progress\.md/);
  assert.match(b, /about 240 minutes/);
  assert.match(b, /<plan path="docs\/plans\/7-p\/plan.md">\nPLAN BODY\n<\/plan>/);
});
