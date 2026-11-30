import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedMedia, detectMedia, hasModels, mediaLinks, mediaType } from './media.js';

test('finds GLB, glTF and PNG among changed files', () => {
  const m = detectMedia([
    { path: 'renders/cart_v2/cart_assembly.glb' },
    { path: 'renders/cart_v2/cart_base_v2.GLB', status: 'added' },
    { path: 'a/scene.gltf' },
    { path: 'renders/cart_v2/front.png' },
    { path: 'part.stl' },
    { path: 'README.md' },
  ]);
  assert.deepEqual(m.models, ['renders/cart_v2/cart_assembly.glb', 'renders/cart_v2/cart_base_v2.GLB', 'a/scene.gltf']);
  assert.deepEqual(m.images, ['renders/cart_v2/front.png']);
  assert.ok(hasModels(m));
});

test('removed files and non-media PRs have nothing to show', () => {
  const m = detectMedia([{ path: 'old.glb', status: 'removed' }, { path: 'src/a.ts' }]);
  assert.deepEqual(m, { models: [], images: [] });
  assert.ok(!hasModels(m));
  assert.ok(!hasModels(null));
});

test('links go through OpenPocket, not GitHub, and carry no token', () => {
  const l = mediaLinks(97, { models: ['r/a b.glb'], images: ['r/x.png'] }, 'https://openpocket.example', 'k1');
  assert.equal(l.models[0]!.url, 'https://openpocket.example/viewer?task=97&path=r%2Fa%20b.glb&v=k1');
  assert.equal(l.models[0]!.fileUrl, 'https://openpocket.example/api/tasks/97/file?path=r%2Fa%20b.glb&v=k1');
  assert.equal(l.images[0]!.url, l.images[0]!.fileUrl);
  assert.ok(!/token|github/i.test(JSON.stringify(l)));
});

test('only changed media can be served', () => {
  const m = { models: ['a.glb'], images: ['b.png'] };
  assert.ok(allowedMedia(m, 'a.glb'));
  assert.ok(!allowedMedia(m, '.env'));
  assert.ok(!allowedMedia(null, 'a.glb'));
  assert.equal(mediaType('a.glb'), 'model/gltf-binary');
  assert.equal(mediaType('a.txt'), null);
});
