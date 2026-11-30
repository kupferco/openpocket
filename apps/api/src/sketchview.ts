// Viewing sketches (plan: docs/plans/sketch-stage.md, part 2). Pure page builders; the route is routes/sketch.ts.
// Sketch HTML is untrusted model output, so it is never served from a page that has anything of ours:
// the outer page (version strip, images) has no script and the sketch sits in a sandboxed iframe whose
// document carries its own CSP (no network, no outside scripts, opaque origin, no cookies sent: the route is
// outside /api and reads no session). The id in the link is the only secret.
import type { Artifact, Sketch, SketchVersion } from './repos/sketches.js';

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// The document inside the iframe. `sandbox` in a CSP also applies when the URL is opened directly.
export const FRAME_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts";
// The outer page: no script at all, images and the frame from this origin only.
export const SHELL_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const IMAGE = /^image\/(png|jpeg|webp|gif)$/;
export const isImage = (a: Artifact): boolean => IMAGE.test(a.contentType);
export const isModel = (a: Artifact): boolean => /\.glb$/i.test(a.name) || a.contentType === 'model/gltf-binary';
export const SCREENSHOT = 'screenshot.png';

function inline(s: string): string {
  return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*\s][^*]*)\*/g, '<em>$1</em>');
}

// Small, safe markdown for copy sketches: headings, bullets, code blocks, paragraphs. Everything is escaped first.
export function renderMarkdown(src: string): string {
  const out: string[] = [];
  let list = false, code = false, para: string[] = [];
  const flush = () => { if (para.length) out.push(`<p>${para.join(' ')}</p>`); para = []; };
  const closeList = () => { if (list) { out.push('</ul>'); list = false; } };
  for (const line of src.split('\n')) {
    if (line.startsWith('```')) { flush(); closeList(); out.push(code ? '</pre>' : '<pre>'); code = !code; continue; }
    if (code) { out.push(esc(line)); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    const b = /^\s*[-*]\s+(.*)$/.exec(line);
    if (h) { flush(); closeList(); out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`); }
    else if (b) { flush(); if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(b[1]!)}</li>`); }
    else if (!line.trim()) { flush(); closeList(); }
    else para.push(inline(line));
  }
  flush(); closeList();
  if (code) out.push('</pre>');
  return out.join('\n');
}

const BASE_CSS = 'body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:16px;color:#1b1f24;background:#fff}code,pre{background:#f1f3f5;border-radius:4px}code{padding:0 4px}pre{padding:10px;overflow:auto}';

// What goes in the iframe. UI: the HTML as written. Copy: the text as a styled page. CAD: nothing (images are shown by the shell).
export function framePage(kind: Sketch['kind'], source: string, before = ''): string {
  if (kind === 'ui') return source;
  if (kind === 'copy' && before.trim()) return beforeAfterPage(before, source);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_CSS}</style>${renderMarkdown(source)}`;
}

// Copy that changes an existing text: the current text and the new one side by side (stacked on a phone).
const BA_CSS = '.ba{display:grid;grid-template-columns:1fr 1fr;gap:12px}.ba section{border:1px solid #b6bcc6;border-radius:8px;padding:4px 12px}.ba h6{margin:10px 0 0;font-size:.8rem;text-transform:uppercase;letter-spacing:.04em;color:#4b5563}@media(max-width:600px){.ba{grid-template-columns:1fr}}';
export function beforeAfterPage(before: string, after: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_CSS}${BA_CSS}</style>` +
    `<div class="ba"><section aria-label="Before"><h6>Before</h6>${renderMarkdown(before)}</section><section aria-label="After"><h6>After</h6>${renderMarkdown(after)}</section></div>`;
}

const base = (id: string, v: number) => `/sketch/${encodeURIComponent(id)}/${v}`;

// The viewing page: header, version strip (links), then the visual. No script.
export function shellPage(sketch: Sketch, versions: number[], row: SketchVersion): string {
  const root = base(sketch.id, row.version);
  const imgs = row.artifacts.filter(isImage).filter((a) => a.name !== SCREENSHOT);
  const models = row.artifacts.filter(isModel);
  const strip = versions.map((n) =>
    `<a class="v${n === row.version ? ' on' : ''}${n === sketch.keptVersion ? ' kept' : ''}" href="${base(sketch.id, n)}"${n === row.version ? ' aria-current="page"' : ''}>${n}</a>`).join('');
  let body: string;
  if (sketch.kind === 'cad') {
    body = imgs.map((a) => `<img src="${root}/file/${encodeURIComponent(a.name)}" alt="${esc(a.name)}">`).join('') || '<p class="muted">This version has no render yet.</p>';
    body = models.map((a) => `<p><a class="open3d" href="/viewer?sketch=${encodeURIComponent(sketch.id)}&amp;v=${row.version}&amp;name=${encodeURIComponent(a.name)}">Open in the 3D viewer</a></p>`).join('') + body;
    body += models.map((a) => `<p><a href="${root}/file/${encodeURIComponent(a.name)}" download>Download ${esc(a.name)} (3D model)</a></p>`).join('');
  } else {
    body = `<iframe title="${esc(sketch.title)}, version ${row.version}" sandbox="allow-scripts" src="${root}/frame" referrerpolicy="no-referrer"></iframe>`;
    body += imgs.map((a) => `<img src="${root}/file/${encodeURIComponent(a.name)}" alt="${esc(a.name)}">`).join('');
  }
  const state = sketch.state === 'kept' ? 'Kept' : 'Not kept';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>${esc(sketch.title)} – sketch</title>
<style>body{font:16px/1.45 system-ui,sans-serif;margin:0;padding:12px;background:#f6f7f9;color:#1b1f24}h1{font-size:1.1rem;margin:0}.muted{color:#4b5563;font-size:.9rem}
.strip{display:flex;gap:8px;overflow-x:auto;padding:10px 0}.v{min-width:44px;height:44px;display:grid;place-items:center;border-radius:8px;border:1px solid #b6bcc6;background:#fff;color:#1b1f24;text-decoration:none;font-weight:600}
.v.on{background:#1d4ed8;border-color:#1d4ed8;color:#fff}.v.kept::after{content:"\\2605";font-size:.7rem;margin-left:2px}
iframe{width:100%;height:76vh;border:1px solid #b6bcc6;border-radius:8px;background:#fff}img{display:block;max-width:100%;margin:8px 0;border-radius:8px;background:#fff}a{color:#1d4ed8}.open3d{display:inline-block;padding:10px 14px;border-radius:8px;background:#1d4ed8;color:#fff;text-decoration:none;font-weight:600}</style></head>
<body><h1>${esc(sketch.title)}</h1><p class="muted">Version ${row.version} of ${versions.length} · ${state} · ${esc(sketch.kind)}</p>
<nav class="strip" aria-label="Versions">${strip}</nav>${row.instruction ? `<p class="muted">Asked for: ${esc(row.instruction.slice(0, 300))}</p>` : ''}<main>${body}</main></body></html>`;
}

// Chromium is optional (not in the default image). Without it the board and chat fall back to the first render, or no thumbnail.
export async function screenshotHtml(url: string): Promise<Buffer | null> {
  try {
    const mod = 'playwright-core';
    const pw = (await import(/* @vite-ignore */ mod)) as { chromium: { launch(o: object): Promise<{ newPage(o: object): Promise<{ goto(u: string, o: object): Promise<unknown>; screenshot(o: object): Promise<Buffer> }>; close(): Promise<void> }> } };
    const browser = await pw.chromium.launch({ args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 780 }, javaScriptEnabled: false });
      await page.goto(url, { timeout: 15_000, waitUntil: 'load' });
      return await page.screenshot({ type: 'png' });
    } finally { await browser.close(); }
  } catch (err) {
    console.error('sketch screenshot unavailable', (err as Error).message);
    return null;
  }
}
