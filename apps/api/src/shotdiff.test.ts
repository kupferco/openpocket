import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { decodePng, diffRasters, changedShots, shotView, captionFor, NO_VISUAL_CHANGE, type Raster } from './shotdiff.js';
import { pairShots } from './shotpairs.js';

const solid = (w: number, h: number, v: number): Raster => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(v) });
const withBlock = (r: Raster, x: number, y: number, w: number, h: number, v: number): Raster => {
  const d = new Uint8Array(r.data);
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) d.fill(v, (j * r.width + i) * 4, (j * r.width + i) * 4 + 3);
  return { ...r, data: d };
};
const ref = (name: string) => ({ name, url: `/x/${name}` });

test('identical images are not changed', () => {
  assert.equal(diffRasters(solid(40, 40, 255), solid(40, 40, 255)).changed, false);
});

test('tiny noise below the threshold is ignored', () => {
  const a = solid(40, 40, 200);
  assert.equal(diffRasters(a, withBlock(a, 0, 0, 40, 40, 205)).changed, false); // 5 < 16 per channel
  assert.equal(diffRasters(a, withBlock(a, 3, 3, 2, 2, 0)).changed, false);     // 4 px < 20 px
});

test('a real change is found with its area', () => {
  const a = solid(100, 100, 255);
  const d = diffRasters(a, withBlock(a, 10, 20, 30, 15, 0));
  assert.equal(d.changed, true);
  assert.deepEqual(d.box, { x: 10, y: 20, w: 30, h: 15 });
  assert.equal(d.pixels, 450);
});

test('a different size counts as changed', () => {
  const d = diffRasters(solid(10, 10, 0), solid(10, 20, 0));
  assert.equal(d.changed, true);
  assert.equal(d.sizeChanged, true);
});

test('changedShots keeps only the shots that differ; new ones stay', () => {
  const base = solid(60, 60, 255);
  const imgs: Record<string, Raster> = {
    'a-phone-light-before.png': base, 'a-phone-light.png': base,
    'b-phone-light-before.png': base, 'b-phone-light.png': withBlock(base, 5, 5, 20, 20, 0),
  };
  const pairs = pairShots([...Object.keys(imgs).map(ref), ref('c-phone-light.png')]);
  const out = changedShots(pairs, (n) => imgs[n] ?? null);
  assert.deepEqual(out.map((c) => c.key).sort(), ['b-phone-light', 'c-phone-light']);
});

test('nothing changed: No visual change, nothing on the card', () => {
  const base = solid(60, 60, 255);
  const pairs = pairShots([ref('a-phone-light-before.png'), ref('a-phone-light.png'), ref('a-desktop-dark-before.png'), ref('a-desktop-dark.png')]);
  const changed = changedShots(pairs, () => base);
  const v = shotView(pairs, changed);
  assert.equal(v.summary, NO_VISUAL_CHANGE);
  assert.equal(v.card.length, 0);
  assert.equal(v.all.length, 2);
});

test('card shows phone in the owner theme; the page has the other variants', () => {
  const a = solid(60, 60, 255), b = withBlock(a, 0, 0, 30, 30, 0);
  const names = ['tasks-phone-light', 'tasks-phone-dark', 'tasks-desktop-light', 'tasks-desktop-dark'];
  const pairs = pairShots(names.flatMap((n) => [ref(`${n}.png`), ref(`${n}-before.png`)]));
  const changed = changedShots(pairs, (n) => (n.endsWith('-before.png') ? a : b));
  const v = shotView(pairs, changed, 'dark');
  assert.equal(v.summary, '1 screen changed');
  assert.deepEqual(v.card.map((c) => c.key), ['tasks-phone-dark']);
  assert.equal(v.page.length, 4);
  assert.equal(v.page[0]!.key, 'tasks-phone-dark');
});

test('card falls back to another variant when only desktop changed', () => {
  const a = solid(60, 60, 255), b = withBlock(a, 0, 0, 30, 30, 0);
  const pairs = pairShots([ref('x-desktop-light.png'), ref('x-desktop-light-before.png')]);
  const v = shotView(pairs, changedShots(pairs, (n) => (n.endsWith('-before.png') ? a : b)));
  assert.equal(v.card.length, 1);
});

test('caption comes from the final answer when it names the screen, else from the diff', () => {
  const a = solid(100, 100, 255), b = withBlock(a, 0, 0, 50, 50, 0);
  const pairs = pairShots([ref('tasks-expanded-phone-light.png'), ref('tasks-expanded-phone-light-before.png')]);
  const c = changedShots(pairs, (n) => (n.endsWith('-before.png') ? a : b))[0]!;
  assert.equal(captionFor(c, 'Done.\n- The tasks card expanded now shows the diff.\nOpenPocket-Todo: x'), 'The tasks card expanded now shows the diff.');
  assert.match(captionFor(c, 'Done.'), /tasks expanded: 25% of the screen changed/);
});

test('decodes a PNG written with filters', () => {
  const w = 2, h = 2;
  const rows = [Buffer.from([0, 10, 20, 30, 255, 40, 50, 60, 255]), Buffer.from([1, 1, 2, 3, 0, 1, 1, 1, 0])]; // row 2: Sub filter
  const idat = deflateSync(Buffer.concat(rows));
  const chunk = (t: string, d: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); return Buffer.concat([len, Buffer.from(t), d, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
  const r = decodePng(png);
  assert.deepEqual([...r.data.slice(0, 4)], [10, 20, 30, 255]);
  assert.deepEqual([...r.data.slice(8, 12)], [1, 2, 3, 0]);
  assert.deepEqual([...r.data.slice(12, 16)], [2, 3, 4, 0]);
});
