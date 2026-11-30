// Guides (plan #481 task 5, OP #501): one markdown file per guide in docs/guides/<id>.md, read by the in-app
// "How do I get this?" modal (GET /api/guides/:id, markdown) and by the public page /guides/<id> (HTML).
// One source, so the two cannot drift. FIELD_GUIDES lists every field that asks for a key or a token;
// guides.test.ts fails if one has no guide, or if a guide is not listed.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Router, type Response } from 'express';
import { esc } from './routes/githubauth.js';

/** Field (as the UI names it) to guide id. */
export const FIELD_GUIDES: Record<string, string> = {
  'github-sign-in': 'github',
  'anthropic-api-key': 'anthropic',
  'github-copilot': 'copilot',
  'codex-api-key': 'codex',
  'gemini-api-key': 'gemini',
  'vercel-token': 'vercel',
  'neon-api-key': 'neon',
  'first-project': 'first-project',
  'approve-and-go-live': 'approve-and-go-live',
  'local-preview': 'local-preview',
};

export interface Guide { id: string; title: string; summary: string; body: string; provider?: string; more?: string }

/** The index order (setup order). Claude, Codex and Copilot are alternatives and sit in one group. */
export const GUIDE_GROUPS: { title: string; note?: string; ids: string[] }[] = [
  { title: '1. GitHub', ids: ['github'] },
  { title: '2. Choose your AI', note: 'Pick one or more. They are alternatives.', ids: ['anthropic', 'codex', 'gemini', 'copilot'] },
  { title: '3. Vercel', ids: ['vercel'] },
  { title: '4. Neon', ids: ['neon'] },
  { title: '5. Your first project', ids: ['first-project'] },
  { title: '6. Approve and go live', ids: ['approve-and-go-live'] },
  { title: '7. Preview on your machine', ids: ['local-preview'] },
];

export const guidesDir = (): string => process.env.GUIDES_DIR ?? new URL('../../../docs/guides', import.meta.url).pathname;
export const isGuideId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9-]{1,40}$/.test(id);

export function parseGuide(id: string, text: string): Guide {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  const meta: Record<string, string> = {};
  for (const line of (m?.[1] ?? '').split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  const more = meta.more && /^https:\/\/[^\s"<>]+$/.test(meta.more) ? meta.more : undefined;
  return { id, title: meta.title ?? id, summary: meta.summary ?? '', body: (m ? m[2]! : text).trim(), ...(more && meta.provider ? { provider: meta.provider, more } : {}) };
}

export function listGuideIds(dir = guidesDir()): string[] {
  try { return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).filter(isGuideId).sort(); } catch { return []; }
}

export function readGuide(id: string, dir = guidesDir()): Guide | null {
  if (!isGuideId(id)) return null;
  try { return parseGuide(id, readFileSync(join(dir, `${id}.md`), 'utf8')); } catch { return null; }
}

const inline = (s: string): string => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

/** Small markdown to HTML for guides: paragraphs, numbered and bullet lists, bold, code, https links. Everything is escaped first. */
export function guideHtml(body: string): string {
  const out: string[] = [];
  let list: 'ol' | 'ul' | null = null;
  const close = (): void => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of body.split('\n')) {
    const ol = /^\d+\.\s+(.*)$/.exec(line), ul = /^[-*]\s+(.*)$/.exec(line);
    if (ol || ul) {
      const kind = ol ? 'ol' : 'ul';
      if (list !== kind) { close(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline((ol ?? ul)![1]!)}</li>`);
    } else { close(); if (line.trim()) out.push(`<p>${inline(line.trim())}</p>`); }
  }
  close();
  return out.join('\n');
}

const CSS = `:root{color-scheme:dark}body{margin:0;background:#0f1115;color:#e8eaee;font:16px/1.5 system-ui,sans-serif}
main{max-width:34rem;margin:6vh auto;padding:0 1rem}.card{background:#181b22;border:1px solid #2a2f3a;border-radius:14px;padding:1.4rem 1.5rem}
h1{font-size:1.3rem;margin:.2rem 0 1rem}h2{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:#9aa3b2;margin:1.4rem 0 .5rem}
a{color:#8ab4ff;text-decoration:none}a:hover{text-decoration:underline}.back{display:inline-block;margin-bottom:1rem;font-size:.9rem}
ol,ul{padding-left:1.3rem}li{padding:.2rem 0}code{background:#ffffff18;padding:0 .25rem;border-radius:4px}.muted{color:#9aa3b2}
ul.idx{list-style:none;padding:0;margin:0}ul.idx li{padding:.5rem 0;border-bottom:1px solid #2a2f3a}.more{margin-top:1.2rem;padding-top:1rem;border-top:1px solid #2a2f3a}`;

function page(res: Response, status: number, title: string, body: string): void {
  res.status(status)
    .setHeader('Content-Type', 'text/html; charset=utf-8')
    .setHeader('Cache-Control', 'no-store')
    .setHeader('X-Frame-Options', 'DENY')
    .setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main><a class="back" href="/">\u2190 Back to OpenPocket</a><div class="card"><h1>${esc(title)}</h1>${body}</div></main></body></html>`);
}

export function guideRoutes(dir = guidesDir()): Router {
  const r = Router();
  r.get('/api/guides/:id', (req, res) => {
    const g = readGuide(req.params.id ?? '', dir);
    if (!g) { res.status(404).json({ error: 'No such guide' }); return; }
    res.json({ id: g.id, title: g.title, summary: g.summary, body: g.body, provider: g.provider ?? null, more: g.more ?? null });
  });
  r.get('/guides', (_req, res) => {
    const known = new Set(GUIDE_GROUPS.flatMap((g) => g.ids));
    const groups = [...GUIDE_GROUPS, { title: 'Other', ids: listGuideIds(dir).filter((id) => !known.has(id)) }];
    const body = groups.map((grp) => {
      const items = grp.ids.map((id) => readGuide(id, dir)).filter((g): g is Guide => !!g)
        .map((g) => `<li><a href="/guides/${g.id}">${esc(g.title)}</a><br><span class="muted">${esc(g.summary)}</span></li>`).join('');
      return items ? `<h2>${esc(grp.title)}</h2>${grp.note ? `<p class="muted">${esc(grp.note)}</p>` : ''}<ul class="idx">${items}</ul>` : '';
    }).join('');
    page(res, 200, 'OpenPocket guides', body);
  });
  r.get('/guides/:id', (req, res) => {
    const g = readGuide(req.params.id ?? '', dir);
    if (!g) { page(res, 404, 'No such guide', '<p><a href="/guides">All guides</a></p>'); return; }
    const more = g.more ? `<p class="more"><a href="${esc(g.more)}" target="_blank" rel="noopener noreferrer">More on ${esc(g.provider ?? '')}\u2019s site</a></p>` : '';
    page(res, 200, g.title, `${guideHtml(g.body)}${more}<p class="muted"><a href="/guides">All guides</a></p>`);
  });
  return r;
}
