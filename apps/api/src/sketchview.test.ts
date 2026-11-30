import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_CSP, SHELL_CSP, framePage, renderMarkdown, shellPage } from './sketchview.js';
import type { Sketch, SketchVersion } from './repos/sketches.js';

const sketch = (o: Partial<Sketch> = {}): Sketch => ({
  id: 'abc123xyz', userId: 1, projectId: 1, kind: 'ui', title: 'Order <flow>', brief: '', state: 'open', currentVersion: 3, keptVersion: 2,
  taskId: null, createdAt: '', lastActivityAt: '', keptAt: null, expiryNoticeAt: null, draftBranch: null, before: '', ...o,
});
const row = (o: Partial<SketchVersion> = {}): SketchVersion => ({ sketchId: 'abc123xyz', version: 3, instruction: 'longer handle', source: '<p>x</p>', artifacts: [], createdAt: '', ...o });

  test('frame CSP blocks the network and outside scripts and sandboxes', () => {
    assert.ok(FRAME_CSP.includes("default-src 'none'"));
    assert.doesNotMatch(FRAME_CSP, /connect-src|https?:/);
    assert.ok(FRAME_CSP.includes('sandbox allow-scripts'));
    assert.ok(!FRAME_CSP.includes('allow-same-origin'));
    assert.ok(!SHELL_CSP.includes('script-src'));
  });
  test('shell has a version strip, marks current and kept, escapes the title and sandboxes the frame', () => {
    const h = shellPage(sketch(), [1, 2, 3], row());
    assert.ok(h.includes('href="/sketch/abc123xyz/1"'));
    assert.match(h, /class="v on"[^>]*href="\/sketch\/abc123xyz\/3"/);
    assert.ok(h.includes('v kept'));
    assert.ok(h.includes('Order &lt;flow&gt;'));
    assert.ok(h.includes('sandbox="allow-scripts"'));
    assert.ok(h.includes('src="/sketch/abc123xyz/3/frame"'));
    assert.ok(!h.includes('<script'));
  });
  test('cad shows renders and a model download, no frame', () => {
    const h = shellPage(sketch({ kind: 'cad' }), [1], row({ version: 1, artifacts: [
      { name: 'iso.png', key: 'k', contentType: 'image/png', bytes: 1 }, { name: 'a.glb', key: 'k2', contentType: 'model/gltf-binary', bytes: 1 }] }));
    assert.ok(h.includes('/sketch/abc123xyz/1/file/iso.png'));
    assert.ok(h.includes('a.glb'));
    assert.ok(h.includes('href="/viewer?sketch=abc123xyz&amp;v=1&amp;name=a.glb"'));
    assert.ok(!h.includes('<iframe'));
  });
  test('ui source is served as written; copy is escaped markdown', () => {
    assert.equal(framePage('ui', '<h1>hi</h1>'), '<h1>hi</h1>');
    const c = framePage('copy', '# T\n- a <b>\n\n`x`');
    assert.ok(c.includes('<h1>T</h1>'));
    assert.ok(c.includes('&lt;b&gt;'));
    assert.ok(c.includes('<code>x</code>'));
    assert.ok(!renderMarkdown('<script>alert(1)</script>').includes('<script>'));
  });
