// Links that open exactly where the change is, never the home page.
// App changes: the preview URL plus the route the coding session reported.
// Repo-only and pipeline changes: the changed file on the branch, at the lines.

import { NAME } from './legacy.js';

export interface LinkFile { path: string; add: number; del: number; line?: number | null; end?: number | null }

// The session ends its final message with `OpenPocket-Preview-Path: /route`.
export function parsePreviewPath(finalAnswer: string | null | undefined): string | null {
  const m = new RegExp(`^\\s*${NAME}-Preview-Path:\\s*(\\S+)\\s*$`, 'im').exec(finalAnswer ?? '');
  return m ? cleanPath(m[1]) : null;
}

// Only a same-site path: starts with one slash, no scheme, no host tricks. "/" alone says nothing.
export function cleanPath(p: string | null | undefined): string | null {
  const s = (p ?? '').trim().replace(/^`+|`+$/g, '');
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || /[\s\u0000-\u001f]/.test(s) || s.length > 300) return null;
  return s === '/' ? null : s;
}

export function withPreviewPath(url: string | null, path: string | null): string | null {
  if (!url || !path) return url;
  try {
    const u = new URL(url);
    const p = new URL(path, 'https://x.invalid');
    // A preview host's switcher link (OP #553) keeps the route in `path`, next to `task`.
    if (u.searchParams.has('task')) { u.searchParams.set('path', `${p.pathname}${p.search}${p.hash}`); return u.toString(); }
    u.pathname = p.pathname;
    u.search = p.search;
    u.hash = p.hash;
    return u.toString();
  } catch {
    return url;
  }
}

// First added line range of a unified diff patch: [start, end].
export function firstChangedRange(patch: string | null | undefined): [number, number] | null {
  if (!patch) return null;
  let line = 0, start = 0, end = 0;
  for (const l of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (h) {
      if (start) break;
      line = Number(h[1]);
      continue;
    }
    if (!line) continue;
    if (l.startsWith('+')) { if (!start) start = line; end = line; line++; }
    else if (l.startsWith('-')) { if (start) break; }
    else if (l.startsWith('\\')) continue;
    else { if (start) break; line++; }
  }
  return start ? [start, end] : null;
}

const WEIGHT = (p: string): number =>
  /(^|\/)README[^/]*$/i.test(p) ? 0 : /\.(md|mdx|rst|txt)$/i.test(p) ? 1 : /(^|\/)LICEN[CS]E/i.test(p) ? 2 : /^\.github\//.test(p) ? 3 : 4;

// The file to open for a change with nothing to run, and where in it.
export function reviewLink(repo: { owner: string; name: string }, branch: string, files: LinkFile[]): string | null {
  if (files.length === 0) return null;
  const f = [...files].sort((a, b) => WEIGHT(a.path) - WEIGHT(b.path))[0]!;
  const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/');
  const base = `https://github.com/${repo.owner}/${repo.name}/blob/${enc(branch)}/${enc(f.path)}`;
  if (!f.line) return base;
  const range = f.end && f.end > f.line ? `L${f.line}-L${f.end}` : `L${f.line}`;
  // Rendered markdown has no line anchors; the plain view does.
  return /\.(md|mdx)$/i.test(f.path) ? `${base}?plain=1#${range}` : `${base}#${range}`;
}

// Adds `v=<rev>` so a browser never shows an older cached build. The rev changes on every new build or run.
export function cacheBust(url: string | null, rev: string | null | undefined): string | null {
  if (!url || !rev) return url;
  try {
    const u = new URL(url);
    u.searchParams.set('v', rev);
    return u.toString();
  } catch {
    return url;
  }
}

// `OpenPocket-Todo: ...` lines in the final answer: what the user has to do, joined, kept short.
export function parseAgentNote(finalAnswer: string | null | undefined): string | null {
  const notes = [...(finalAnswer ?? '').matchAll(new RegExp(`^\\s*${NAME}-Todo:\\s*(.+?)\\s*$`, 'gim'))].map((m) => m[1]!.replace(/\s+/g, ' '));
  if (!notes.length) return null;
  const s = notes.join(' ');
  return s.length > 160 ? `${s.slice(0, 159).trimEnd()}…` : s;
}

// `OpenPocket-Step: ...` lines: what the person does outside the browser, in order. Commands go in `backticks`.
// Stored as a JSON array (null when there are none). At most 10 steps of 300 characters.
export function parseAgentSteps(finalAnswer: string | null | undefined): string | null {
  const steps = [...(finalAnswer ?? '').matchAll(new RegExp(`^\\s*${NAME}-Step:\\s*(.+?)\\s*$`, 'gim'))]
    .map((m) => m[1]!.replace(/\s+/g, ' ').slice(0, 300))
    .slice(0, 10);
  return steps.length ? JSON.stringify(steps) : null;
}

// `OpenPocket-Safe: ...`: the session's plain statement on whether merging is safe.
export function parseAgentSafe(finalAnswer: string | null | undefined): string | null {
  const m = new RegExp(`^\\s*${NAME}-Safe:\\s*(.+?)\\s*$`, 'im').exec(finalAnswer ?? '');
  if (!m) return null;
  const s = m[1]!.replace(/\s+/g, ' ');
  return s.length > 160 ? `${s.slice(0, 159).trimEnd()}…` : s;
}
