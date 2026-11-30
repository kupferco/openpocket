import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FIELD_GUIDES, guideHtml, listGuideIds, parseGuide, readGuide } from './guides.js';

test('every key field has a guide', () => {
  for (const [field, id] of Object.entries(FIELD_GUIDES)) assert.ok(readGuide(id), `field ${field} has no guide docs/guides/${id}.md`);
});

test('every guide file belongs to a field and has the shape the rules ask for', () => {
  const used = new Set(Object.values(FIELD_GUIDES));
  for (const id of listGuideIds()) {
    assert.ok(used.has(id), `docs/guides/${id}.md is not listed in FIELD_GUIDES`);
    const g = readGuide(id)!;
    assert.ok(g.title && g.summary, `${id} needs a title and summary`);
    assert.match(g.body, /^1\. /m, `${id} needs numbered steps`);
    assert.match(g.body, /\*\*Check it worked/, `${id} needs a check step`);
    assert.match(g.body, /\*\*If it did not work/, `${id} needs an error section`);
  }
});

test('the first-run screens only point at guides that exist', () => {
  const src = readFileSync(new URL('../../web/src/FirstRunPage.tsx', import.meta.url), 'utf8');
  const ids = [...src.matchAll(/<Guide(?:Link|Help) id="([a-z0-9-]+)"|(?:setGuide|useGuide)\('([a-z0-9-]+)'/g)].map((m) => (m[1] ?? m[2])!);
  assert.ok(ids.length > 0);
  for (const id of ids) assert.ok(readGuide(id), `GuideLink ${id} has no guide`);
});

test('guideHtml escapes markup and only links https', () => {
  const h = guideHtml('1. Press **Save** <script>x</script> [a](javascript:alert(1)) [b](https://x.io)\n- `k`');
  assert.ok(!h.includes('<script>'));
  assert.ok(!h.includes('href="javascript'));
  assert.ok(h.includes('<a href="https://x.io"'));
  assert.ok(h.includes('<ol>') && h.includes('<ul>') && h.includes('<code>k</code>'));
});

test('parseGuide reads the front matter', () => {
  const g = parseGuide('x', '---\ntitle: T\nsummary: S\n---\nbody');
  assert.deepEqual([g.title, g.summary, g.body], ['T', 'S', 'body']);
});

test('guides with a provider link it with https, and the page links back to the app', () => {
  const g = parseGuide('x', '---\ntitle: T\nsummary: S\nprovider: Vercel\nmore: https://vercel.com/docs\n---\n1. a');
  assert.equal(g.provider, 'Vercel');
  assert.equal(g.more, 'https://vercel.com/docs');
  assert.equal(parseGuide('x', '---\ntitle: T\nprovider: V\nmore: javascript:alert(1)\n---\n1. a').more, undefined);
  for (const id of ['github', 'anthropic', 'copilot', 'codex', 'vercel', 'neon']) assert.ok(readGuide(id)?.more, `${id} needs a provider link`);
});
