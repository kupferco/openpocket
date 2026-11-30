import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchVersion, isNewVersion, isPreviewHost } from './version.ts';

test('a changed version is new, an unknown one is not', () => {
  assert.equal(isNewVersion('a', 'b'), true);
  assert.equal(isNewVersion('a', 'a'), false);
  assert.equal(isNewVersion(null, 'b'), false);
  assert.equal(isNewVersion('a', null), false);
});

test('preview hosts are recognised, production is not', () => {
  assert.equal(isPreviewHost('myapp-git-feat-x-team.vercel.app'), true);
  assert.equal(isPreviewHost('myapp.vercel.app'), false);
  assert.equal(isPreviewHost('example.com'), false);
});

test('fetchVersion reads the version and survives errors', async () => {
  const ok = (async () => new Response(JSON.stringify({ version: 'abc' }))) as unknown as typeof fetch;
  assert.equal(await fetchVersion(ok), 'abc');
  const bad = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  assert.equal(await fetchVersion(bad), null);
});
