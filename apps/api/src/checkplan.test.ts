import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planChecks, checkLabelChange, checkLabelFor } from './checkplan.js';

const base = { maxFiles: 5, maxLines: 150, enabled: true };
const f = (path: string, add = 10, del = 0) => ({ path, add, del });

test('a small change gets light checks', () => {
  assert.equal(planChecks({ ...base, files: [f('apps/web/src/a.tsx'), f('apps/web/src/b.tsx')] }).level, 'light');
});
test('docs only is skip', () => {
  assert.equal(planChecks({ ...base, files: [f('README.md'), f('docs/x.md')] }).level, 'skip');
});
test('limits: 6 files or 151 lines is full, 5 files and 150 lines is light', () => {
  assert.equal(planChecks({ ...base, files: Array.from({ length: 6 }, (_, n) => f(`a/${n}.ts`, 1)) }).level, 'full');
  assert.equal(planChecks({ ...base, files: [f('a.ts', 100, 51)] }).level, 'full');
  assert.equal(planChecks({ ...base, files: Array.from({ length: 5 }, (_, n) => f(`a/${n}.ts`, 30)) }).level, 'light');
});
test('shared config, lockfile, types and database are never light', () => {
  for (const p of ['package-lock.json', 'package.json', 'tsconfig.json', 'apps/api/src/schema.sql', 'db/migrations/1.sql', 'apps/api/src/types.ts', '.github/workflows/deploy.yml', 'x.d.ts'])
    assert.equal(planChecks({ ...base, files: [f('a.ts'), f(p)] }).level, 'full', p);
});
test('database and workflow kinds are full; settings can turn it off or raise the limits', () => {
  assert.equal(planChecks({ ...base, files: [f('a.ts')], kind: 'workflow' }).level, 'full');
  assert.equal(planChecks({ ...base, files: [f('a.ts')], also: ['database'] }).level, 'full');
  assert.equal(planChecks({ ...base, enabled: false, files: [f('a.ts')] }).level, 'full');
  assert.equal(planChecks({ ...base, maxFiles: 8, files: Array.from({ length: 8 }, (_, n) => f(`a/${n}.ts`, 1)) }).level, 'light');
  assert.equal(planChecks({ ...base, files: [] }).level, 'full');
});
test('label change adds the level and removes the others', () => {
  assert.deepEqual(checkLabelChange(['op-checks-full', 'bug'], 'light'), { add: checkLabelFor('light'), remove: ['op-checks-full'] });
  assert.equal(checkLabelChange(['op-checks-light'], 'light'), null);
});
