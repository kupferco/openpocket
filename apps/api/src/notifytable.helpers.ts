import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Site { file: string; key: string; push: 'true' | 'false' | 'expr' | 'none'; src: string }

const FILES = ['service.ts', 'projects.ts'];

// Splits the arguments of a call at top level (ignores commas in strings, templates, brackets).
function topLevelArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '', q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string;
    if (q) {
      cur += c;
      if (c === '\\') { cur += s[++i] ?? ''; continue; }
      if (c === q) q = '';
      else if (q === '`' && c === '$' && s[i + 1] === '{') { /* nested template expr kept in the string */ }
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { q = c; cur += c; continue; }
    if ('({['.includes(c)) depth++;
    if (')}]'.includes(c)) depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function field(obj: string, name: string): string {
  const m = obj.match(new RegExp(`\\b${name}:\\s*('(?:[^'\\\\]|\\\\.)*'|\`[^\`]*\`|[^,\\n]+)`));
  return m ? (m[1] ?? '').trim() : '';
}

export function announceSites(): Site[] {
  const sites: Site[] = [];
  for (const file of FILES) {
    const text = readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), 'utf8');
    const seen = new Map<string, number>();
    for (const m of text.matchAll(/\bawait announce\(/g)) {
      let i = (m.index ?? 0) + m[0].length, depth = 1, q = '';
      const start = i;
      for (; i < text.length && depth > 0; i++) {
        const c = text[i] as string;
        if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
        if (c === "'" || c === '"' || c === '`') q = c;
        else if (c === '(') depth++;
        else if (c === ')') depth--;
      }
      const args = topLevelArgs(text.slice(start, i - 1));
      const obj = args[0] ?? '';
      const p = args[1];
      const push = p === undefined ? 'none' : p === 'true' ? 'true' : p === 'false' ? 'false' : 'expr';
      const status = field(obj, 'status') || field(obj, 'title');
      const summary = field(obj, 'summary');
      let key = `${file}: ${status}${summary ? ' / ' + summary : ''}`.replace(/\s+/g, ' ').slice(0, 110);
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > 1) key += ` #${n}`;
      sites.push({ file, key, push, src: obj });
    }
  }
  return sites;
}
