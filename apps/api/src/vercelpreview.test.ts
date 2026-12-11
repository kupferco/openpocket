import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vercelFromComments, vercelFromDeployments, pickVercel, vercelFailureNote, readsVercelPreview } from './vercelpreview.js';
import { classifyChange } from './changetype.js';
import { kindsFromChange } from './kind.js';
import { withPreviewPath } from './deeplink.js';

const ready = '[vc]: #abc\n| Name | Status | Preview | Updated |\n| :--- | :----- | :------ | :------ |\n| **openblah** | ✅ Ready ([Inspect](https://vercel.com/acme/openblah/Dx1)) | [Visit Preview](https://openblah-git-feat-guest-acme.vercel.app) | now |';

test('reads the ready preview from the vercel bot comment', () => {
  const v = vercelFromComments(['hi', ready])!;
  assert.equal(v.state, 'ready');
  assert.equal(v.url, 'https://openblah-git-feat-guest-acme.vercel.app');
  assert.equal(v.inspectUrl, 'https://vercel.com/acme/openblah/Dx1');
});

test('a failed build is failed with the vercel link and no preview url', () => {
  const v = vercelFromComments([ready.replace('✅ Ready', '❌ Failed')])!;
  assert.equal(v.state, 'failed');
  assert.equal(v.url, null);
  assert.match(vercelFailureNote(v), /Vercel build failed: https:\/\/vercel\.com/);
});

test('other comments are ignored', () => {
  assert.equal(vercelFromComments(['looks good', 'see https://example.com']), null);
});

test('reads the Preview deployment status, newest first, ignores other environments', () => {
  const v = vercelFromDeployments([
    { environment: 'Production', statuses: [{ state: 'success', environmentUrl: 'https://openblah.com', targetUrl: null }] },
    { environment: 'Preview', statuses: [{ state: 'success', environmentUrl: 'https://openblah-git-x-acme.vercel.app', targetUrl: 'https://vercel.com/k/openblah/1' }] },
  ])!;
  assert.equal(v.state, 'ready');
  assert.equal(v.url, 'https://openblah-git-x-acme.vercel.app');
  const f = vercelFromDeployments([{ environment: 'Preview', statuses: [{ state: 'failure', environmentUrl: null, targetUrl: 'https://vercel.com/k/openblah/2' }] }])!;
  assert.equal(f.state, 'failed');
  assert.equal(f.inspectUrl, 'https://vercel.com/k/openblah/2');
  assert.equal(pickVercel(null, v), v);
});

test('the preview path is added to the vercel link', () => {
  assert.equal(withPreviewPath('https://openblah-git-x-acme.vercel.app', '/j/demo'), 'https://openblah-git-x-acme.vercel.app/j/demo');
});

test('hosting config and build scripts are a preview change, not a workflow change', () => {
  const c = (files: string[]) => kindsFromChange(classifyChange({ files, hasPreview: false, appPaths: [], workflowPaths: [] })!);
  assert.equal(c(['apps/landing/vercel.json', 'apps/landing/build-vercel.sh']).kind, 'preview');
  assert.equal(c(['apps/landing/vercel.json', 'apps/landing/mock/index.html']).kind, 'preview');
  assert.equal(c(['.github/workflows/ci.yml']).kind, 'workflow');
  assert.equal(c(['scripts/deploy.sh']).kind, 'workflow');
});

test('only projects whose previews are on Vercel read a Vercel link', () => {
  assert.equal(readsVercelPreview('vercel'), true);
  for (const k of ['cloudrun', 'firebase', 'static', 'cad', null, undefined]) assert.equal(readsVercelPreview(k), false);
});
