import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { affectedTests, buildGraph, testFiles, ROOT, byWorkspace } from './affected-tests.mjs';
import { ALWAYS_RUN, isScanningTest } from './always-run-tests.mjs';

// A small repo: a imports b, c.test.ts only names schema.sql as text, guard.test.ts is always-run.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'affected-'));
  const put = (f, s) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), s); };
  put('apps/api/src/b.ts', 'export const b = 1;\n');
  put('apps/api/src/a.ts', "import { b } from './b.js';\nexport const a = b;\n");
  put('apps/api/src/a.test.ts', "import { a } from './a.js';\n");
  put('apps/api/src/d.ts', 'export const d = 1;\n');
  put('apps/api/src/d.test.ts', "import { d } from './d.js';\n");
  put('apps/api/src/schema.sql', 'select 1;\n');
  put('apps/api/src/c.test.ts', "import { readFileSync } from 'node:fs';\nreadFileSync(new URL('./schema.sql', import.meta.url));\n");
  put('apps/api/src/e.test.ts', 'x\n');
  put('apps/api/src/f.test.ts', 'x\n');
  put('apps/api/src/g.test.ts', 'x\n');
  put('apps/api/src/h.test.ts', 'x\n');
  put('apps/api/src/i.test.ts', 'x\n');
  put('apps/api/src/j.test.ts', 'x\n');
  put('apps/api/src/k.test.ts', 'x\n');
  put('apps/api/src/legacy.test.ts', "readdirSync('.');\n");
  put('apps/web/src/w.test.ts', 'x\n');
  return root;
}

test('a changed file selects the tests that import it, directly or through another file', () => {
  const root = fixture();
  const r = affectedTests(['apps/api/src/b.ts'], root);
  assert.equal(r.mode, 'selected');
  assert.ok(r.tests.includes('apps/api/src/a.test.ts'));
  assert.ok(!r.tests.includes('apps/api/src/d.test.ts'));
  assert.equal(r.selected, r.tests.length);
  assert.equal(r.total, 12);
});

test('a test that names a file as a path is affected by it', () => {
  const r = affectedTests(['apps/api/src/schema.sql'], fixture());
  assert.equal(r.mode, 'selected');
  assert.ok(r.tests.includes('apps/api/src/c.test.ts'));
});

test('the always-run tests that exist are added', () => {
  const r = affectedTests(['apps/api/src/d.ts'], fixture());
  assert.ok(r.tests.includes('apps/api/src/legacy.test.ts'));
  assert.ok(r.tests.includes('apps/api/src/d.test.ts'));
});

test('a union of changed files selects what any of them affects', () => {
  const r = affectedTests(['apps/api/src/b.ts', 'apps/api/src/d.ts'], fixture());
  assert.ok(r.tests.includes('apps/api/src/a.test.ts') && r.tests.includes('apps/api/src/d.test.ts'));
});

test('fails open: no list, lockfile, workflow, unknown file, huge selection', () => {
  const root = fixture();
  for (const files of [[], ['package-lock.json'], ['.github/workflows/deploy.yml'], ['apps/api/src/nope.ts'], ['Dockerfile']]) {
    const r = affectedTests(files, root);
    assert.equal(r.mode, 'all', JSON.stringify(files));
    assert.equal(r.selected, r.total);
  }
  assert.equal(affectedTests(undefined, root).mode, 'all');
});

test('docs and images select only the always-run tests', () => {
  const r = affectedTests(['docs/plans/x.md', 'README.md'], fixture());
  assert.equal(r.mode, 'selected');
  assert.deepEqual(r.tests, ['apps/api/src/legacy.test.ts']);
});

test('groups a selection per workspace with package-relative paths', () => {
  const r = affectedTests(['apps/api/src/d.ts'], fixture());
  assert.deepEqual(byWorkspace(r)['@openpocket/api'].includes('src/d.test.ts'), true);
});

// OP #778: a test that scans the repo is always-run by detection, not by a hand-kept list.
test('every test file that scans the repo is selected for any change', () => {
  const r = affectedTests(['docs/x.md'], ROOT);
  const missing = testFiles(ROOT).map((t) => t.file)
    .filter((f) => isScanningTest(readFileSync(join(ROOT, f), 'utf8')) && !r.tests.includes(f));
  assert.deepEqual(missing, []);
  const fx = affectedTests(['docs/x.md'], fixture());
  assert.ok(fx.tests.includes('apps/api/src/legacy.test.ts'));
});

test('every always-run file exists', () => {
  const all = new Set(testFiles(ROOT).map((t) => t.file));
  assert.deepEqual(ALWAYS_RUN.filter((f) => !all.has(f)), []);
});

test('the real repo graph builds and a hub change stays a selection or says why not', () => {
  const g = buildGraph(ROOT);
  const r = affectedTests(['apps/api/src/tasktitle.ts'], ROOT, g);
  assert.ok(r.mode === 'all' ? r.reason.length > 0 : r.selected < r.total);
});
