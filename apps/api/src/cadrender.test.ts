import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artifactsFromReply, renderCad } from './cadrender.js';
import { config } from './config.js';

test('reply becomes views in order plus model.glb, malformed entries dropped', () => {
  const a = artifactsFromReply({ images: [{ name: 'part-top.png', base64: 'AA' }, { name: 'x-iso.png', base64: 'BB' }, { base64: '' }, { name: 'dup-iso', base64: 'CC' }], glb: { base64: 'GG' } });
  assert.deepEqual(a.map((x) => x.name), ['iso.png', 'top.png', 'model.glb']);
  assert.equal(a[2]!.contentType, 'model/gltf-binary');
  assert.deepEqual(artifactsFromReply(null), []);
});
test('without a renderer URL it says so', async () => {
  (config as { cadRenderUrl: string }).cadRenderUrl = '';
  const r = await renderCad('x');
  assert.equal(r.ok, false);
});
test('calls the connector with the script and maps errors to plain messages', async () => {
  (config as { cadRenderUrl: string }).cadRenderUrl = 'http://render.test/';
  let body = '';
  const ok = await renderCad('print(1)', (async (_u: unknown, init?: RequestInit) => { body = String(init?.body); return new Response(JSON.stringify({ images: [{ name: 'iso', base64: 'AA' }], glb: { base64: 'GG' } })); }) as typeof fetch);
  assert.ok(ok.ok && ok.value.length === 2);
  assert.equal(JSON.parse(body).script, 'print(1)');
  const bad = await renderCad('x', (async () => new Response('SyntaxError at line 2', { status: 422 })) as typeof fetch);
  assert.ok(!bad.ok && bad.message.includes('422') && bad.message.includes('SyntaxError'));
  const down = await renderCad('x', (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch);
  assert.ok(!down.ok && down.message.includes('could not be reached'));
  (config as { cadRenderUrl: string }).cadRenderUrl = '';
});
