import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeployable, workflowPathFilters, matchesPath, parseAppPaths } from './deployable.js';

const none = { appPaths: [], workflowPaths: [] };

test('docs-only PR with a preview is deployable', () => {
  assert.equal(isDeployable({ files: ['docs/index.html', 'docs/a.md'], hasPreview: true, ...none }), true);
});

test('docs-only PR with no preview and no matching paths is findings-only', () => {
  assert.equal(isDeployable({ files: ['docs/findings.md', 'NOTES.md'], hasPreview: false, ...none }), false);
  assert.equal(isDeployable({ files: ['docs/findings.md'], hasPreview: false, appPaths: ['web/'], workflowPaths: ['src/**'] }), false);
});

test('docs-only PR under the project app paths is deployable', () => {
  assert.equal(isDeployable({ files: ['docs/x.md'], hasPreview: false, appPaths: ['docs/'], workflowPaths: [] }), true);
});

test('docs-only PR matching a deploy workflow path filter is deployable', () => {
  assert.equal(isDeployable({ files: ['docs/x.md'], hasPreview: false, appPaths: [], workflowPaths: ['docs/**'] }), true);
});

test('code changes and empty PRs', () => {
  assert.equal(isDeployable({ files: ['src/a.ts'], hasPreview: false, ...none }), true);
  assert.equal(isDeployable({ files: [], hasPreview: true, ...none }), false);
});

test('reads paths filters from workflows', () => {
  const y = `name: Control UI
on:
  push:
    branches: [main]
    paths:
      - 'docs/**'
      - "scripts/build-site.js"
  pull_request:
    paths: [docs/**, package.json]
  workflow_dispatch:
jobs:
  build:
    paths:
      - nope
`;
  assert.deepEqual(workflowPathFilters(y), ['docs/**', 'scripts/build-site.js', 'docs/**', 'package.json']);
  assert.deepEqual(workflowPathFilters('on: push\njobs: {}\n'), []);
});

test('path matching', () => {
  assert.equal(matchesPath('docs/a/b.md', ['docs/']), true);
  assert.equal(matchesPath('docs/a/b.md', ['docs']), true);
  assert.equal(matchesPath('docs/a/b.md', ['docs/*']), false);
  assert.equal(matchesPath('docs/a/b.md', ['docs/**']), true);
  assert.equal(matchesPath('x/docs/b.md', ['**/docs/*.md']), true);
  assert.equal(matchesPath('other/b.md', ['docs/']), false);
  assert.deepEqual(parseAppPaths('docs/\n docs/, site/'), ['docs/', 'site/']);
});
