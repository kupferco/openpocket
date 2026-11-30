import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signupPage, signupDocument } from './routes/welcome.js';
import { renderSitePage } from './routes/landing.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');

test('legal pages build with their links and no placeholders left', () => {
  execFileSync('node', ['site/build.mjs'], { cwd: root, env: { ...process.env, APP_URL: 'https://app.example.test/', CONTACT_EMAIL: 'a@example.test' } });
  const page = (f: string) => readFileSync(join(root, 'site/dist', f), 'utf8');
  for (const f of ['terms.html', 'privacy.html']) {
    assert.ok(!/\{\{/.test(page(f)), `${f} has an unfilled placeholder`);
    assert.match(page(f), /href="https:\/\/app\.example\.test\/signup"/);
  }
  assert.match(page('terms.html'), /Terms of service/);
  assert.match(page('privacy.html'), /a@example\.test/);
});

test('/signup links the terms and privacy pages when the landing page is set', () => {
  assert.match(signupPage('/x', 'https://l.example.test'), /https:\/\/l\.example\.test\/terms.*https:\/\/l\.example\.test\/privacy/s);
  assert.match(signupPage('/x'), /href="\/terms"/);
});

test('the app serves the legal page source with its own stylesheet and no placeholders left', () => {
  const out = renderSitePage(readFileSync(join(root, 'site/src/terms.html'), 'utf8'), 'https://p.example.test', 'a@example.test', '2026-01-01');
  assert.ok(!/\{\{/.test(out));
  assert.match(out, /href="\/legal\/style\.css"/);
  assert.match(out, /href="https:\/\/p\.example\.test\/signup"/);
});

test('/signup uses the shared stylesheet and a primary button', () => {
  const out = signupDocument('Sign up for OpenPocket', signupPage('/x'));
  assert.match(out, /href="\/legal\/style\.css"/);
  assert.match(out, /class="btn primary block"[^>]*href="\/x">Continue with GitHub/);
});
