// The legal pages (terms, privacy), served by the app too (OP #502 follow-up), so a preview or a
// hosted instance shows them without any sign-in. Same source as the Vercel site (site/src).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router, type Request } from 'express';
import { config } from '../config.js';
import { originOf } from './githubinstall.js';

const here = dirname(fileURLToPath(import.meta.url));

function siteDir(): string | null {
  for (const d of [process.env.SITE_DIR, join(process.cwd(), 'site/src'), join(here, '../../../../site/src')]) {
    if (d && existsSync(join(d, 'terms.html'))) return d;
  }
  return null;
}

// Fills the placeholders and points the page's own links at the routes this app serves.
export function renderSitePage(source: string, appUrl: string, contact: string, updated: string): string {
  const values: Record<string, string> = { APP_URL: appUrl, CONTACT_EMAIL: contact, UPDATED: updated };
  return source
    .replace(/\{\{(\w+)\}\}/g, (m, k: string) => values[k] ?? m)
    .replace('href="/style.css"', 'href="/legal/style.css"');
}

export function landingRoutes(): Router {
  const r = Router();
  const dir = siteDir();
  if (!dir) return r;
  const page = (file: string) => (req: Request, res: import('express').Response) => {
    const base = config.publicUrl || originOf(req);
    const body = renderSitePage(readFileSync(join(dir, file), 'utf8'), base, process.env.CONTACT_EMAIL || 'hello@getopenpocket.example', process.env.LEGAL_UPDATED || '2026-11-28');
    res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').setHeader('Cache-Control', 'no-cache').send(body);
  };
  r.get('/terms', page('terms.html'));
  r.get('/privacy', page('privacy.html'));
  r.get('/legal/style.css', (_req, res) => {
    res.type('text/css').setHeader('Cache-Control', 'no-cache').send(readFileSync(join(dir, 'style.css'), 'utf8'));
  });
  return r;
}
