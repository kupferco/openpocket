import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubInstanceAddresses, SCRUB_SED } from './docscrub.js';
import { planHeader } from './plan.js';
import { diagnosisHeader } from './diagnosis.js';

const j = (...p: string[]) => p.join('');
const HOST = j('viber-', 'f7sxvx63aq', '-nw.a.run.app');

test('a task link on any host becomes relative, a Cloud Run instance host is removed', () => {
  assert.equal(scrubInstanceAddresses(`- Link: https://${HOST}/?task=675`), '- Link: /?task=675');
  assert.equal(scrubInstanceAddresses('Link: https://op.example.org/?task=12 and http://localhost:8080/?task=3'), 'Link: /?task=12 and /?task=3');
  assert.equal(scrubInstanceAddresses(`see ${HOST}/health`), 'see (instance address removed)/health');
  assert.equal(scrubInstanceAddresses('Task: OP-637, /?task=OP-637'), 'Task: OP-637, /?task=OP-637');
});

test('the headers never hold an instance address, even if given one', () => {
  const link = `https://${HOST}/?task=9`;
  for (const h of [planHeader({ id: 9, title: 'T' }, link, '2026-12-01'), diagnosisHeader({ id: 9, title: 'T' }, link, '2026-12-01')]) {
    assert.ok(!h.includes(HOST));
    assert.match(h, /- Link: \/\?task=9/);
  }
});

test('the sed script the workflow runs gives the same result as the function', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrub-'));
  const f = join(dir, 'plan.md');
  const text = `- Link: https://${HOST}/?task=675\nHost ${HOST}\nFine: /?task=4\n`;
  writeFileSync(f, text);
  execFileSync('sed', ['-E', '-i', SCRUB_SED, f]);
  assert.equal(readFileSync(f, 'utf8'), scrubInstanceAddresses(text));
  const { WORKFLOW } = await import('./onboard.js');
  assert.ok(WORKFLOW.includes('name: Scrub instance addresses'));
  assert.ok(WORKFLOW.indexOf('name: Scrub instance addresses') < WORKFLOW.indexOf('name: Push the branch'));
  assert.ok(WORKFLOW.includes(SCRUB_SED));
  const yml = readFileSync(join(import.meta.dirname ?? '.', '../../../.github/workflows/openpocket.yml'), 'utf8');
  assert.ok(yml.includes(SCRUB_SED));
});
