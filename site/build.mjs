// Builds the public site: Vite builds the landing page (index.html) into dist/, then the legal pages in src/ are copied beside it
// with {{PLACEHOLDERS}} filled from the environment. The app and the Dockerfile read src/ directly and are not affected.
// APP_URL: the hosted OpenPocket app (a *.vercel.app address the owner claims). CONTACT_EMAIL: shown on the legal pages.
import { build } from 'vite';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, 'src');
const out = join(here, 'dist');
const values = {
  APP_URL: (process.env.APP_URL || 'https://open-pocket.vercel.app').replace(/\/+$/, ''),
  CONTACT_EMAIL: process.env.CONTACT_EMAIL || 'hello@getopenpocket.example',
  UPDATED: process.env.LEGAL_UPDATED || '2026-11-28',
};

rmSync(out, { recursive: true, force: true });
await build({ root: here, logLevel: 'warn' });
mkdirSync(out, { recursive: true });
for (const f of readdirSync(src)) {
  if (existsSync(join(out, f))) throw new Error(`${f}: the legal page clashes with a landing build file`);
}
cpSync(src, out, { recursive: true });
for (const f of readdirSync(out)) {
  if (!f.endsWith('.html')) continue;
  const p = join(out, f);
  const text = readFileSync(p, 'utf8').replace(/\{\{(\w+)\}\}/g, (m, k) => {
    if (!(k in values)) throw new Error(`${f}: unknown placeholder ${m}`);
    return values[k];
  });
  writeFileSync(p, text);
}
console.log(`site built in ${out}`);
