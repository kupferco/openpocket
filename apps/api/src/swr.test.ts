import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSwr } from './swr.js';

test('OP #768: peek never waits for the load, a later peek sees its result', async () => {
  let t = 0; let calls = 0;
  const s = createSwr<string>(1000, () => t);
  const load = () => new Promise<string>((res) => setTimeout(() => { calls++; res('v'); }, 30));
  const first = s.peek('k', load);
  assert.equal(first.value, null);
  assert.equal(first.refreshing, true);
  s.peek('k', load); // shares the read in flight
  await s.refresh('k', load);
  assert.equal(calls, 1);
  assert.equal(s.peek('k', load).value, 'v');
  t = 5000; // stale: old value now, new read in the background
  assert.equal(s.peek('k', load).value, 'v');
});

test('OP #768: a failing load keeps the old value and never throws into the page', async () => {
  const s = createSwr<number>(0);
  await s.refresh('k', async () => 1);
  s.peek('k', async () => { throw new Error('github down'); });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.peek('k', async () => { throw new Error('x'); }).value, 1);
});

test('OP #768: the feature page request makes no GitHub call it waits for', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'featureapi.ts'), 'utf8');
  const page = src.slice(src.indexOf('const githubFacts'), src.indexOf('const detail = async'));
  assert.match(src, /const CHECKS_WAIT_MS = 0;/);
  assert.match(page, /factsCache\.peek\(/);
  assert.doesNotMatch(page.slice(page.indexOf('const githubFacts'), page.indexOf('const branchChecks')).replace(/const load = async[\s\S]*?\};\n/, ''), /await github\./);
  const overlap = src.slice(src.indexOf('const overlapOf'), src.indexOf('const label = async'));
  assert.match(overlap, /verdictCache\.peek\(/);
  assert.doesNotMatch(overlap, /await projectFeatureVerdicts/);
});
