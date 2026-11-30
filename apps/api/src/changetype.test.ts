import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyChange } from './changetype.js';

const c = (files: string[], over = {}) => classifyChange({ files, hasPreview: false, appPaths: [], workflowPaths: [], ...over });

test('README and licence are repo-only', () => assert.deepEqual(c(['README.md', 'LICENSE']), { type: 'repo', also: [] }));
test('workflows are pipeline', () => assert.deepEqual(c(['.github/workflows/deploy.yml', 'README.md']), { type: 'pipeline', also: ['repo'] }));
test('app plus docs is app', () => assert.deepEqual(c(['src/a.ts', 'README.md']), { type: 'app', also: ['repo'] }));
test('app beats pipeline', () => assert.deepEqual(c(['src/a.ts', 'Dockerfile']), { type: 'app', also: ['pipeline'] }));
test('database beats app', () => assert.deepEqual(c(['src/a.ts', 'migrations/001.sql']), { type: 'database', also: ['app'] }));
test('docs under app paths are app', () => assert.equal(c(['docs/a.md'], { appPaths: ['docs'] })?.type, 'app'));
test('docs with a reported preview are app', () => assert.equal(c(['README.md'], { hasPreview: true })?.type, 'app'));
test('no files, no type', () => assert.equal(c([]), null));

test('CAD models and their renders are repo-only, so no web preview is expected', () => {
  assert.equal(c(['renders/cart_v2/cart_assembly.glb', 'renders/cart_v2/view.png'])?.type, 'repo');
});
