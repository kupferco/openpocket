import test from 'node:test';
import assert from 'node:assert/strict';
import { needsPreview, previewSavings, isVisualFile } from './previewrule.js';

test('backend, api, db, tests, docs, plans, pipeline: no preview', () => {
  for (const f of ['apps/api/src/service.ts', 'apps/api/src/schema.sql', 'apps/api/src/x.test.ts', 'README.md', 'docs/plans/a.md', '.github/workflows/deploy.yml', 'src/server/db.ts'])
    assert.equal(isVisualFile(f), false, f);
  assert.equal(needsPreview({ files: ['apps/api/src/a.ts', 'docs/x.md'] }), false);
});
test('web, UI, styles, renders: preview', () => {
  for (const f of ['apps/web/src/App.tsx', 'src/components/Button.tsx', 'site/index.html', 'a.css', 'cad/renders/top.png', 'pond/part.glb'])
    assert.equal(isVisualFile(f), true, f);
  assert.equal(needsPreview({ files: ['apps/api/a.ts', 'apps/web/b.tsx'] }), true);
  assert.equal(needsPreview({ files: ['apps/api/a.ts', 'apps/web/src/live.ts'] }), false);
});
test('kind and unknowns', () => {
  assert.equal(needsPreview({ files: null }), null);
  assert.equal(needsPreview({ files: ['a.ts'], kind: 'preview', chosenKind: true }), true);
  assert.equal(needsPreview({ files: ['apps/web/a.tsx'], taskType: 'planning' }), false);
});
test('savings per week', () => {
  const s = previewSavings([
    { id: 1, at: '2026-11-16T10:00:00Z', files: ['apps/api/a.ts'] },
    { id: 2, at: '2026-11-17T10:00:00Z', files: ['apps/web/a.tsx'] },
    { id: 3, at: '2026-11-18T10:00:00Z', files: ['a.ts'], previewMinutes: 10 },
  ]);
  assert.deepEqual(s.weeks, [{ week: '2026-11-16', tasks: 3, skipped: 2, minutes: 16 }]);
  assert.equal(s.avgPerWeek.runs, 2);
});

import { readFileSync } from 'node:fs';
import { changesOnlyDocs, DOC_ONLY_CASE } from './previewrule.js';

test('plan and document commits start no checks; code stays fail-closed', () => {
  assert.equal(changesOnlyDocs(['docs/plans/plan-x.md']), true);
  assert.equal(changesOnlyDocs(['README.md', 'docs/notes.txt']), true);
  assert.equal(changesOnlyDocs(['docs/plans/a.md', 'apps/api/src/a.ts']), false);
  assert.equal(changesOnlyDocs(['docs/run.sh']), false);
  assert.equal(changesOnlyDocs(['.github/workflows/deploy.yml']), false);
  assert.equal(changesOnlyDocs([]), false);
  assert.equal(changesOnlyDocs(null), false);
});
test('workflows use the same docs-only list and gate checks on it', () => {
  for (const f of ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml']) {
    const y = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(y.includes(`${DOC_ONLY_CASE}) ;;`), `${f} case list`);
    if (f.includes('templates')) {
      assert.match(y, /check:\n\s+needs: changes\n(\s+#.*\n)?\s+if: .*needs\.changes\.outputs\.code == 'true'/, f);
      assert.match(y, /code=true\n/, f);
    } else {
      // OP #628: the gate is a step of `check`, not a job of its own (a job bills a whole minute for two seconds).
      assert.ok(!/^  (changes|visual):/m.test(y), `${f}: no separate gate jobs`);
      assert.match(y, /needs: check\n\s+if: .*needs\.check\.outputs\.visual == 'true'/, f);
    }
  }
});

import { guessPreview, previewOffReason, PREVIEW_OFF_TEXT } from './previewrule.js';
test('OP #625 automatic preview off: nothing visual, database, planning, and back on with visual files', () => {
  assert.equal(previewOffReason({ files: ['docs/a.md', 'scripts/x.sh', '.github/workflows/a.yml', 'apps/api/src/a.ts', 'apps/api/src/a.test.ts'] }), 'nothing_visual');
  assert.equal(previewOffReason({ files: ['db/migrations/001.sql', 'apps/web/src/App.tsx'] }), 'database');
  assert.equal(guessPreview({ files: ['db/migrations/001.sql', 'apps/web/src/App.tsx'] }), false);
  assert.equal(previewOffReason({ files: ['x'], taskType: 'diagnosis' }), 'nothing_visual');
  assert.equal(previewOffReason({ files: ['x'], taskType: 'planning' }), 'nothing_visual');
  assert.equal(previewOffReason({ files: ['apps/web/src/App.tsx'] }), null);
  assert.equal(previewOffReason({ files: null }), null);
  assert.equal(guessPreview({ files: ['apps/web/src/App.tsx', 'src/a.ts'] }), true);
  assert.match(PREVIEW_OFF_TEXT.database, /preview database can't run this change/);
  // the owner can still switch it on
  assert.equal(needsPreview({ files: ['db/migrations/001.sql'], choice: true }), true);
});
