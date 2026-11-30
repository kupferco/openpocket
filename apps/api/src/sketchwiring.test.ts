import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adviseWiring, parseWiring, WIRING_ADVICE } from './sketchwiring.js';
import { beforeAfterPage, framePage } from './sketchview.js';

test('parseWiring reads one word', () => {
  assert.equal(parseWiring('task'), true);
  assert.equal(parseWiring(' "Task".'), true);
  assert.equal(parseWiring('sketch'), false);
  assert.equal(parseWiring(''), false);
});
test('advice only when the model says task; errors give none', async () => {
  assert.equal(await adviseWiring('x', async () => 'task'), WIRING_ADVICE);
  assert.equal(await adviseWiring('x', async () => 'sketch'), null);
  assert.equal(await adviseWiring('x', async () => { throw new Error('no'); }), null);
  assert.equal(await adviseWiring('x', () => new Promise(() => {}), 20), null);
});
test('copy with a before text shows before and after, escaped', () => {
  const h = framePage('copy', 'New <b>text</b>', 'Old text');
  assert.match(h, /Before/);
  assert.match(h, /After/);
  assert.match(h, /Old text/);
  assert.ok(!h.includes('<b>text</b>'));
  assert.ok(!framePage('copy', 'Only new').includes('Before'));
  assert.ok(beforeAfterPage('a', 'b').includes('class="ba"'));
});
