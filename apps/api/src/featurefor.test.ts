import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// OP #696 (plan #694): every task lives in a feature. These tests read the source, like taskIdArg and legacy.test.ts.
const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
const read = (f: string): string => readFileSync(join(here, f), 'utf8');

test('every file that makes a task through createTask also gives it a feature (featureFor)', () => {
  const makers = files.filter((f) => /\bcreateTask\(/.test(read(f)) && f !== 'tasks.ts');
  assert.ok(makers.length >= 3, `expected several creators, found ${makers.join(', ')}`);
  for (const f of makers) assert.match(read(f), /\bfeatureFor\(|\bstartTask\(/, `${f} makes a task without a feature`);
});

test('the planning spawn puts the tasks in the plan task’s feature', () => {
  const s = read('service.ts');
  assert.match(s, /planFeatureId/);
  assert.match(s, /startTask\(project, spawnTitle\(it\.title, it\.after\), brief, dep, false, 'change', undefined, undefined, undefined, planFeatureId\)/);
});

test('the one-task special case is gone: no soloGoOut, no solo reads, no wording', () => {
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /soloGoOut|ensureSoloRelease|backfillSoloReleases|soloTitle|\br\.solo\b|\.solo\b/, `${f} still has the solo special case`);
    assert.doesNotMatch(s, /solo feature|feature of one|One-task feature deploy/i, `${f} still says solo feature`);
  }
});

test('a task’s pull request targets its feature branch and is merged as it is', () => {
  const s = read('service.ts');
  assert.match(s, /createPull\(repoOf\(project\), task\.branch, await taskPrBase\(project, task\)/);
  const e = read('releaseengine.ts');
  assert.match(e, /retargetPull\?\.\(repo, t\.prNumber, r\.branch\)/);
  assert.match(e, /pr = \{ number: t\.prNumber \}/);
});

test('an empty feature is never closed or deleted by itself (Q6)', () => {
  const e = read('releaseengine.ts');
  assert.doesNotMatch(e, /state: 'closed' \}\); \/\/ its one task moved away/);
});

// OP #707: taking a task out never makes a feature, and gone tasks never block the counts or the delete.
test('removeTask makes no feature and the tool message does not say it goes to prod on its own', () => {
  const e = read('releaseengine.ts');
  const body = e.slice(e.indexOf('export async function removeTask('), e.indexOf('// ---- The two approval points'));
  assert.doesNotMatch(body, /featureFor\(|createFeature\(/);
  assert.match(body, /taskIsGone\(t\)/);
  for (const f of ['featureapi.ts', 'mcp.ts']) assert.doesNotMatch(read(f), /goes to prod on its own/, `${f} still says it goes to prod on its own`);
});

test('the feature counts, Next and Delete all read markGone, so a closed task never counts', () => {
  const a = read('featureapi.ts');
  assert.match(a, /countReleaseTasks\(/); // tasksIn / tasksTotal: one grouped query that leaves out closed and archived tasks
  assert.match(read('repos/releases.ts'), /t\.state <> 'closed' AND t\.archive_override IS DISTINCT FROM 'archived'/);
  assert.match(a, /nextHeldBy\(openRts\)/);
  assert.match(a, /openRts\.filter\(\(x\) => !x\.gone\)\.length/); // delete gate in the detail
  assert.match(a, /rows\.filter\(\(x\) => !x\.gone\)\.length/); // delete itself
  assert.equal((read('releaseengine.ts').match(/nextHeldBy\(await markGone\(/g) ?? []).length, 2);
});
