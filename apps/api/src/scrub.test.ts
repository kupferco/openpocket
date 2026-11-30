import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Personal data and real project names must not come back into the tree.
// The terms are assembled from pieces so this file does not contain them.
const j = (...p: string[]) => p.join('');
const TERMS: Array<[string, RegExp]> = [
  ['owner first name', new RegExp(`\\b${j('Da', 'ni')}\\b`)],
  ['project name', new RegExp(j('House', 'keeper'), 'i')],
  ['project name', new RegExp(j('Tera', 'Pay'), 'i')],
  ['repo name', new RegExp(j('lv-', 'notas'), 'i')],
  ['project name', new RegExp(`\\b${j('Po', 'nd')}\\b`)],
  ['GCP project id', new RegExp(j('housekeeper', '-[a-z0-9]+-[0-9]+'), 'i')],
  ['other project GCP id', new RegExp(j('shopping', '-450413'))],
  ['owner full name', new RegExp(`\\b${j('Dan', 'iel')}\\b`)],
  ['owner surname', new RegExp(`\\b${j('Kup', 'fer')}\\b`)],
  ['owner email domain', new RegExp(j('kupfer', '\\.co'), 'i')],
  ['owner GCP project', new RegExp(j('viber-', 'kupferco'), 'i')],
  ['instance host', new RegExp(j('viber-', 'f7sxvx63aq'), 'i')],
  ['Cloud Run host of an instance', new RegExp(`viber-[a-z0-9]{10}-[a-z]{2}\\.a\\.run\\.app`, 'i')],
  ['email address', /\b[\w.+-]+@(gmail|outlook|hotmail|icloud|yahoo)\.com\b/i],
];

// Nothing is skipped but lockfiles and binaries: plans and docs are public too.
// LICENSE names the copyright holder, which is public by design.
const SKIP = [/package-lock\.json$/, /\.(png|jpg|ico|woff2?)$/, /^LICENSE$/];

test('no personal data or real project names in tracked files', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const hits: string[] = [];
  for (const f of files) {
    if (SKIP.some((r) => r.test(f)) || f.endsWith('scrub.test.ts')) continue;
    let text: string;
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    text.split('\n').forEach((line, i) => {
      for (const [what, re] of TERMS) if (re.test(line)) hits.push(`${f}:${i + 1} (${what})`);
    });
  }
  assert.deepEqual(hits, []);
});

test('screenshots are never tracked and the two known fake test values are allowlisted for the scanner', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.deepEqual(files.filter((f) => /^docs\/screenshots\//.test(f)), []);
  const toml = readFileSync(join(root, '.gitleaks.toml'), 'utf8');
  assert.match(toml, /apps\/api\/package\\.json/);
  assert.match(toml, /apps\/api\/src\/firstrun\\.test\\.ts/);
});
