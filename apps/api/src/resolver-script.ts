// Part 2 of the conflict strategy (docs/plans/plan-conflict-strategy.md): the mechanical
// resolver. Plain Node (ESM, no dependencies) as a string, because app workflows run it inside
// the app's repo, where OpenPocket's code is not available. The workflow writes it to a temp
// file and runs it in the middle of a merge. `resolver.test.ts` runs this exact source against
// real git repositories.
//
// It resolves only: lockfiles (package-lock.json is regenerated), generated files (main's
// copy), OpenPocket's own workflow file (main's copy), and pure-addition union merges
// (both sides added where the base had nothing) in CSS, markdown bullets and single-line
// imports / list entries / registrations. It never touches the database schema (schema files,
// Atlas files, anything under migrations), auth, secrets or deploy config: those are
// reported as `risky`. Anything else is `unresolved`. Prints one JSON line:
// {resolved: string[], unresolved: [{file, reason}], risky: string[]}. Exit 0 only when
// every conflicted file was resolved.
import { NEVER_AUTO } from './neverauto.js';

export const RESOLVER_SCRIPT = String.raw`
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const NEVER = ${JSON.stringify(NEVER_AUTO)}.map(([s, f, why]) => [new RegExp(s, f), why]);
function neverReason(file) {
  for (const [re, why] of NEVER) if (re.test(file)) return why;
  return null;
}

const GENERATED = /^docs\/screenshots\//;
const OWN_WORKFLOW = /^\.github\/workflows\/openpocket\.ya?ml$/;
const importLine = (l) => /^\s*(import\s.+|export\s.+\sfrom\s.+|const\s.+=\s*require\(.+\));?\s*$/.test(l) && !/[{(]\s*$/.test(l);
const entryLine = (l) => /^\s*[\w'"./:@*-]+\s*,\s*$/.test(l) || /^\s*\{[^{}]*\}\s*,\s*$/.test(l) || /^\s*[\w'"-]+\s*:\s*[^{}()\[\]]+,\s*$/.test(l);
const callLine = (l) => {
  if (!/^\s*[\w$.]+\(.*\);?\s*$/.test(l)) return false;
  let d = 0;
  for (const c of l) { if (c === '(') d++; else if (c === ')') d--; if (d < 0) return false; }
  return d === 0;
};
const codeLine = (l) => l.trim() === '' || importLine(l) || entryLine(l) || callLine(l);
const bulletLine = (l) => l.trim() === '' || /^\s*([-*+]|\d+\.)\s+\S.*$/.test(l);
const balanced = (lines) => {
  let d = 0;
  for (const c of lines.join('\n')) { if (c === '{') d++; else if (c === '}') d--; if (d < 0) return false; }
  return d === 0;
};

// Which line test applies to this file, or null when a union merge is not allowed at all.
function unionRule(file) {
  if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file)) return (lines) => lines.every(codeLine);
  if (/\.md$/.test(file)) return (lines) => lines.every(bulletLine);
  if (/\.css$/.test(file)) return (lines) => balanced(lines);
  return null;
}

// Parse a diff3 conflicted text. Returns null when a hunk is not a pure addition.
function unionMerge(text, ok) {
  const lines = text.split('\n');
  const out = [];
  let i = 0, hunks = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith('<<<<<<< ')) { out.push(lines[i++]); continue; }
    const ours = [], base = [], theirs = [];
    let part = ours;
    i++;
    for (; i < lines.length && !lines[i].startsWith('>>>>>>> '); i++) {
      if (lines[i].startsWith('||||||| ')) part = base;
      else if (lines[i] === '=======') part = theirs;
      else part.push(lines[i]);
    }
    if (i >= lines.length) return null;
    i++;
    if (base.length > 0) return null;
    if (!ok(ours) || !ok(theirs)) return null;
    const same = ours.length === theirs.length && ours.every((l, k) => l === theirs[k]);
    out.push(...ours);
    if (!same) out.push(...theirs);
    hunks++;
  }
  return hunks ? out.join('\n') : null;
}

function resolveFile(file) {
  const why = neverReason(file);
  if (why) return { risky: why };
  if (GENERATED.test(file) || OWN_WORKFLOW.test(file)) {
    try { git('checkout', '--theirs', '--', file); git('add', '--', file); } catch { try { git('rm', '-q', '--', file); } catch (e) { return { reason: 'could not take main\'s copy' }; } }
    return { ok: true };
  }
  if (/(^|\/)package-lock\.json$/.test(file)) {
    try {
      git('checkout', '--ours', '--', file);
      const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.';
      execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'ignore' });
      git('add', '--', file);
      return { ok: true };
    } catch { return { reason: 'the lockfile could not be regenerated' }; }
  }
  if (/(^|\/)(yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|go\.sum)$/.test(file)) return { reason: 'lockfile this resolver cannot regenerate' };
  const rule = unionRule(file);
  if (!rule) return { reason: 'a file type that is not safe to merge by script' };
  try { git('checkout', '--merge', '--conflict=diff3', '--', file); } catch { return { reason: 'both sides changed or removed the file' }; }
  const merged = unionMerge(readFileSync(file, 'utf8'), rule);
  if (merged === null) return { reason: 'both sides changed the same lines' };
  writeFileSync(file, merged);
  git('add', '--', file);
  return { ok: true };
}

const files = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
const result = { resolved: [], unresolved: [], risky: [] };
for (const f of files) {
  const r = resolveFile(f);
  if (r.ok) result.resolved.push(f);
  else if (r.risky) { result.risky.push(f); result.unresolved.push({ file: f, reason: r.risky + ' is never merged by script' }); }
  else result.unresolved.push({ file: f, reason: r.reason });
}
console.log(JSON.stringify(result));
process.exit(result.unresolved.length ? 1 : 0);
`;
