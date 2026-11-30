import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recheckAfterPreview } from './checkstate.js';
import { hookRules } from './onboard.js';

test('a preview callback read that still says running is read again later', () => {
  assert.equal(recheckAfterPreview('running'), true);
  for (const r of ['passed', 'failed', 'none', 'skipped']) assert.equal(recheckAfterPreview(r), false);
});

test('/hooks/preview replies before the handler runs', () => {
  const src = readFileSync(new URL('./routes/hooks.ts', import.meta.url), 'utf8');
  const i = src.indexOf("hooks.post('/preview'");
  const block = src.slice(i, src.indexOf("hooks.post('/deploy'", i) > 0 ? undefined : undefined);
  assert.ok(block.indexOf('res.json({ ok: true, task: task.id') < block.indexOf("record({ type: 'preview.ready'"));
  assert.doesNotMatch(block, /await record\(\{ type: 'preview.ready'/);
});

test('the preview callback template retries', () => {
  assert.match(hookRules(), /--retry 3 --retry-all-errors/);
});
