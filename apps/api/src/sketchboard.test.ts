import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thumbPath } from './sketchboard.js';

const art = (name: string, contentType: string) => ({ name, key: `k/${name}`, contentType, bytes: 1 });

test('CAD thumbnail is the first PNG render, never the GLB', () => {
  const a = [art('model.glb', 'model/gltf-binary'), art('iso.png', 'image/png'), art('front.png', 'image/png')];
  assert.equal(thumbPath({ id: 'abc123xyz', kind: 'cad' }, 2, a), '/sketch/abc123xyz/2/file/iso.png');
});
test('CAD without a render has no thumbnail', () => {
  assert.equal(thumbPath({ id: 'abc123xyz', kind: 'cad' }, 1, [art('model.glb', 'model/gltf-binary')]), null);
});
test('UI and copy use the page screenshot', () => {
  assert.equal(thumbPath({ id: 'abc123xyz', kind: 'ui' }, 3, []), '/sketch/abc123xyz/3/shot.png');
  assert.equal(thumbPath({ id: 'abc123xyz', kind: 'copy' }, 1, []), '/sketch/abc123xyz/1/shot.png');
});
test('no version, no thumbnail', () => {
  assert.equal(thumbPath({ id: 'abc123xyz', kind: 'ui' }, 0, []), null);
});
