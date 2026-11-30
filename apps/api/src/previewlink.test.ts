import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFileLinks, fallbackLines, firebaseChannelUrl } from './previewlink.js';
import { noPreview, spoken, taskStatus, type StatusInput } from './status.js';

const base: StatusInput = {
  state: 'pr_open', runActive: false, lastNote: null, summary: null, followups: 0,
  previewUrl: null, checks: 'passed', checksDetail: null, conflicts: false, codeChanged: true,
};

// Regression: Demo Site #45 and #47 were "Ready for you" with no link to check the work.
test('a project with no Cloud Run preview cannot reach Ready for you without a URL', () => {
  for (const previewKind of [undefined, null, 'cloudrun', 'firebase', 'static']) {
    for (const state of ['pr_open', 'preview_ready']) {
      const s = taskStatus({ ...base, state, previewKind });
      assert.notEqual(s.key, 'ready', `${previewKind} ${state}`);
      assert.equal(s.key, 'nopreview');
      assert.match(s.waiting ?? '', /^No preview yet: /);
      assert.match(spoken(s), /No preview yet/);
    }
  }
});

test('with a URL it is Ready for you, and the URL arrives with the status', () => {
  const s = taskStatus({ ...base, state: 'preview_ready', previewUrl: 'https://p' });
  assert.equal(s.key, 'ready');
});

test('each preview kind says why there is no preview and what to do', () => {
  assert.match(noPreview('firebase').reason, /Firebase/);
  assert.match(noPreview('static').next, /static-preview/);
  assert.match(noPreview('cloudrun').next, /pull request/);
});

test('a Firebase channel URL is read from the newest PR comment that has one', () => {
  const old = 'Visit the preview URL for this PR (updated for commit 1): https://demo-site-abc--pr47-feat-x-1a2b3c.web.app';
  const fresh = '✅ Deployed: https://demo-site-abc--pr47-feat-x-9z8y7x.web.app.';
  assert.equal(firebaseChannelUrl(['hi', old, fresh]), 'https://demo-site-abc--pr47-feat-x-9z8y7x.web.app');
  assert.equal(firebaseChannelUrl(['no link', 'https://example.com']), null);
});

test('fallback links point at changed render files on GitHub', () => {
  const links = changedFileLinks({ owner: 'o', name: 'demo-site' }, 'feat/cart', [{ path: 'docs/img/cart 1.png' }, { path: 'src/a.ts' }]);
  assert.deepEqual(links, ['https://github.com/o/demo-site/blob/feat/cart/docs/img/cart%201.png']);
  assert.equal(fallbackLines('https://pr', links), 'Pull request: https://pr Changed files: https://github.com/o/demo-site/blob/feat/cart/docs/img/cart%201.png');
});
