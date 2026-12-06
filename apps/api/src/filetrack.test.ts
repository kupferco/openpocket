import './testrefs.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyReport, cleanPath, cleanPaths, effectiveFiles, holdsFiles, neverMechanical, neverMechanicalIn, relativeTo, workingOn, MAX_FILES_PER_TASK } from './filetrack.js';
import { overlapsOf, pathsOverlap } from './conflictengine.js';
import { overlapNote } from './overlap.js';
import { WORKFLOW } from './onboard.js';

test('paths are repo-relative and clean', () => {
  assert.deepEqual(cleanPath('./apps/api/src/a.ts'), { path: 'apps/api/src/a.ts' });
  assert.deepEqual(cleanPath('apps//api/'), { ignored: 'apps/api/' });
  for (const bad of ['/etc/passwd', '../x.ts', 'a/../../b', 'C:/x', '~/x', '', '  ', 'a\\b', 'a\0b', 5, null]) assert.equal(cleanPath(bad), null, String(bad));
});

test('lockfiles and generated files are ignored, not rejected', () => {
  const c = cleanPaths(['package-lock.json', 'apps/web/package-lock.json', 'docs/screenshots/a.png', 'src/a.ts', '../no']);
  assert.deepEqual(c.paths, ['src/a.ts']);
  assert.equal(c.ignored.length, 3);
  assert.equal(c.rejected.length, 1);
});

test('a list is capped at 200 and deduplicated', () => {
  const many = Array.from({ length: 250 }, (_, i) => `f${i}.ts`);
  const c = cleanPaths([...many, 'f0.ts']);
  assert.equal(c.paths.length, MAX_FILES_PER_TASK);
  assert.equal(c.truncated, true);
});

test('the edit hook path becomes repo-relative', () => {
  assert.equal(relativeTo('/work/repo', '/work/repo/src/a.ts'), 'src/a.ts');
  assert.equal(relativeTo('/work/repo/', '/work/repo/src/a.ts'), 'src/a.ts');
  assert.equal(relativeTo('/work/repo', '/elsewhere/a.ts'), null);
  assert.equal(relativeTo('/work/repo', 'src/a.ts'), 'src/a.ts');
});

test('a folder never overlaps anything, only the same file does (OP #693 D)', () => {
  assert.equal(pathsOverlap('apps/', 'apps/a.ts'), false);
  assert.equal(pathsOverlap('apps/a.ts', 'apps/'), false);
  assert.equal(pathsOverlap('a.ts', 'a.ts'), true);
  assert.equal(pathsOverlap('a.ts', 'b.ts'), false);
  assert.deepEqual(cleanPaths(['apps/', 'apps/a.ts']).paths, ['apps/a.ts']);
});

test('overlaps are found per task, lowest number first, per file', () => {
  const o = overlapsOf(['a.ts', 'b.ts', 'apps/'], [{ id: 9, files: ['apps/x.ts'] }, { id: 3, files: ['b.ts', 'z.ts'] }, { id: 5, files: ['q.ts'] }]);
  assert.deepEqual(o, [{ taskId: 3, shared: ['b.ts'] }]);
  assert.deepEqual(overlapsOf([], [{ id: 1, files: ['a.ts'] }]), []);
});

test('the PR diff is added to what a session reported and old folder rows are dropped', () => {
  const e = effectiveFiles([{ path: 'apps/', source: 'declared' }, { path: 'apps/a.ts', source: 'declared' }], ['apps/b.ts']);
  assert.deepEqual(e.paths.sort(), ['apps/a.ts', 'apps/b.ts']);
  assert.deepEqual(effectiveFiles([{ path: 'apps/', source: 'declared' }], null), { paths: [], from: 'none' });
});

test('the heads-up reads declared files, so it shows before any PR exists', () => {
  const mine = effectiveFiles([{ path: 'service.ts', source: 'declared' }], null).paths;
  assert.equal(overlapNote(mine, [{ id: 612, files: ['service.ts'] }]), 'Touches files that OP-612 is also changing (service.ts).');
});

test('reported files plus the PR files; the PR files alone when nothing was reported', () => {
  assert.deepEqual(effectiveFiles([{ path: 'a.ts', source: 'declared' }, { path: 'b.ts', source: 'edit' }], ['pr.ts']), { paths: ['a.ts', 'b.ts', 'pr.ts'], from: 'reported' });
  assert.deepEqual(effectiveFiles([], ['pr.ts', 'package-lock.json']), { paths: ['pr.ts'], from: 'pr' });
  assert.deepEqual(effectiveFiles([{ path: 'a.ts', source: 'declared', releasedAt: '2026-01-01' }], null), { paths: [], from: 'none' });
});

test('files stay live until the task is Live, Closed or Paused', () => {
  for (const state of ['queued', 'working', 'pr_open', 'preview_ready', 'on_staging', 'prod_queued']) assert.equal(holdsFiles({ state }), true, state);
  assert.equal(holdsFiles({ state: 'merged', prodState: 'deploying' }), true);
  assert.equal(holdsFiles({ state: 'merged', prodState: 'live' }), false);
  for (const state of ['closed', 'stopped', 'backlog', 'awaiting', 'failed', 'no_changes']) assert.equal(holdsFiles({ state }), false, state);
});

test('set replaces what was declared but keeps what was edited', () => {
  const cur = [{ path: 'a.ts', source: 'declared' as const }, { path: 'b.ts', source: 'edit' as const }];
  const r = applyReport(cur, ['c.ts'], 'set', 'declared');
  assert.deepEqual(r.files.map((f) => f.path).sort(), ['b.ts', 'c.ts']);
  assert.deepEqual(r.added, ['c.ts']);
});

test('add keeps everything, and an edit of a declared file counts as edited', () => {
  const cur = [{ path: 'a.ts', source: 'declared' as const }];
  const r = applyReport(cur, ['a.ts', 'n.ts'], 'add', 'edit');
  assert.deepEqual(r.files, [{ path: 'a.ts', source: 'edit' }, { path: 'n.ts', source: 'edit' }]);
  assert.deepEqual(r.added, ['n.ts']);
  // declaring a file that was edited does not downgrade it
  assert.equal(applyReport(r.files, ['a.ts'], 'add', 'declared').files.find((f) => f.path === 'a.ts')!.source, 'edit');
});

test('the cap holds for reports too', () => {
  const cur = Array.from({ length: 200 }, (_, i) => ({ path: `f${i}.ts`, source: 'edit' as const }));
  const r = applyReport(cur, ['extra.ts'], 'add', 'edit');
  assert.equal(r.files.length, 200);
  assert.equal(r.truncated, true);
});

test('the never-mechanical list is fixed in code: schema, migrations, auth, deploy config', () => {
  assert.equal(neverMechanical('apps/api/src/schema.sql'), 'database schema');
  assert.equal(neverMechanical('db/migrations/001.sql'), 'database schema');
  assert.equal(neverMechanical('apps/api/src/oauth.ts'), 'auth code');
  assert.equal(neverMechanical('.env.production'), 'secrets');
  assert.equal(neverMechanical('Dockerfile'), 'deploy config');
  assert.equal(neverMechanical('apps/web/src/App.tsx'), null);
  assert.deepEqual(neverMechanicalIn(['a.ts', 'schema.sql']).map((x) => x.path), ['schema.sql']);
});

test('working on line shows five files and the rest as a count', () => {
  assert.equal(workingOn(['a', 'b']), 'a, b');
  assert.equal(workingOn(['a', 'b', 'c', 'd', 'e', 'f', 'g']), 'a, b, c, d, e and 2 more');
});

test('the workflow reports edited paths and offers the declare helper, paths only', () => {
  assert.ok(WORKFLOW.includes('/hooks/files'));
  assert.ok(WORKFLOW.includes('PreToolUse'));
  assert.ok(WORKFLOW.includes('openpocket-files'));
  // the edit hook sends the path, never file content
  const hook = WORKFLOW.slice(WORKFLOW.indexOf('files.sh" <<'), WORKFLOW.indexOf('chmod +x "$D/files.sh"'));
  assert.ok(!/content|new_string|old_string/.test(hook));
});
