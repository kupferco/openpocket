import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STACK_FILES, STACK_START, stackRules, starterQuestion, withStackBlock } from './stackrules.js';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../templates/starter');

test('the rules name every required rule', () => {
  const r = stackRules();
  for (const needle of ['Never add Next.js', 'db/schema.sql', 'needs_database', 'No secrets in code', 'Do not deploy']) assert.ok(r.includes(needle), needle);
});

test('rendering a rules file for each agent', () => {
  for (const f of STACK_FILES) {
    const text = withStackBlock(null, f);
    assert.ok(text.includes(STACK_START) && text.includes('Never add Next.js'));
  }
});

test('rendering keeps existing text and replaces only the marked block', () => {
  const once = withStackBlock('# Mine\n\nKeep me.\n', 'AGENTS.md');
  assert.ok(once.startsWith('# Mine') && once.includes('Keep me.'));
  const stale = once.replace('Never add Next.js', 'OLD RULE');
  const again = withStackBlock(stale, 'AGENTS.md');
  assert.equal(again, once);
  assert.equal(withStackBlock(once, 'AGENTS.md'), once, 'idempotent');
});

test("the starter's rules files match what onboarding renders", () => {
  for (const f of STACK_FILES) assert.equal(readFileSync(join(starter, f), 'utf8'), withStackBlock(null, f), f);
});

test('onboarding asks before adding vercel.json or api/ to an existing repo', () => {
  assert.equal(starterQuestion({ packageJson: false, vercelJson: false, apiDir: false }), null);
  assert.equal(starterQuestion({ packageJson: true, vercelJson: true, apiDir: true }), null);
  assert.match(starterQuestion({ packageJson: true, vercelJson: false, apiDir: false })!, /vercel\.json.*api\/.*Nothing was added/);
});
