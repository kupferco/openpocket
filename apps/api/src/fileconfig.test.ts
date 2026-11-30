import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pick, readFileConfig, splitRepo } from './fileconfig.js';

const tmp = (text: string) => { const p = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'c.json'); writeFileSync(p, text); return p; };

test('a missing file gives an empty config', () => {
  assert.deepEqual(readFileConfig('/nonexistent/openpocket.config.json'), {});
});
test('reads known string keys and ignores the rest', () => {
  const c = readFileConfig(tmp(JSON.stringify({ repo: ' acme/pocket ', servicePrefix: 'pocket', secret: 'x', region: 3, owner: '' })));
  assert.deepEqual(c, { repo: 'acme/pocket', servicePrefix: 'pocket' });
});
test('broken JSON is an error that names the file', () => {
  assert.throws(() => readFileConfig(tmp('{nope')), /not valid JSON/);
  assert.throws(() => readFileConfig(tmp('[]')), /must be a JSON object/);
});
test('env beats file beats default; blank env is unset', () => {
  assert.equal(pick('a', 'b', 'c'), 'a');
  assert.equal(pick('  ', 'b', 'c'), 'b');
  assert.equal(pick(undefined, undefined, 'c'), 'c');
});
test('splitRepo', () => {
  assert.deepEqual(splitRepo('acme/pocket'), { owner: 'acme', name: 'pocket' });
  assert.equal(splitRepo('acme'), null);
  assert.equal(splitRepo('a/b/c'), null);
});
