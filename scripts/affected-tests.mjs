// OP #637: which tests does a change need? One selector for the in-between round, the prod push and the merged group.
//
//   node scripts/affected-tests.mjs --files <changed-files.txt>      JSON on stdout
//   node scripts/affected-tests.mjs --git <base>                     the files changed since <base>
//
// The graph: a test is affected when it imports a changed file, directly or through other files, or when its text
// names a changed file as a path (`new URL('./schema.sql', import.meta.url)`, `join(root, 'docs/x.md')`), which is
// how most of this repo's file-reading tests depend on what they do not import. The ALWAYS_RUN list plus every test that
// scans the repo (found by reading it) is added every time. Anything unknown fails open to every test: a missing file list, a changed lockfile, a workflow,
// a file outside the packages that nothing names, or a selection that is most of the suite anyway.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { ALWAYS_RUN, isScanningTest } from './always-run-tests.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');
const PACKAGES = [
  { dir: 'apps/api', tests: 'apps/api/src', test: /\.test\.ts$/, ws: '@openpocket/api' },
  { dir: 'apps/web', tests: 'apps/web/src', test: /\.test\.ts$/, ws: '@openpocket/web' },
  { dir: 'apps/agent', tests: 'apps/agent/test', test: /\.test\.mjs$/, ws: '@openpocket/agent' },
];
const SOURCE = /\.(ts|tsx|mjs|js|cjs|sql|json|ya?ml|sh|md)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'docs', 'coverage', '.vite']);
// A selection this large is the suite in all but name: run it all and say so.
export const FAN_OUT_LIMIT = 0.7;
// Changes that can break any test, or that no import graph sees.
const GLOBAL = /^(package(-lock)?\.json|tsconfig[^/]*\.json|\.nvmrc|\.github\/|scripts\/(affected-tests|always-run-tests)|apps\/[^/]+\/(package\.json|tsconfig[^/]*\.json)|templates\/starter\/)/;
// Changes no test can notice.
const INERT = /(\.(md|mdx|txt|png|jpe?g|gif|webp|svg|ico)$)|^docs\/|^\.openpocket\/|^LICENSE/;

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (SOURCE.test(e.name)) out.push(p);
  }
  return out;
}

const toPosix = (p) => p.split('\\').join('/');

/** Candidate files a specifier or a path literal could mean, relative to the repo root. */
function resolveCandidates(spec, fromFile, rootFiles) {
  const base = posix.dirname(fromFile);
  const rels = spec.startsWith('.') ? [posix.normalize(posix.join(base, spec))] : [posix.normalize(spec), posix.normalize(posix.join(base, spec))];
  const out = [];
  for (const r of rels) {
    const noExt = r.replace(/\.(js|jsx|mjs)$/, '');
    for (const c of [r, `${noExt}.ts`, `${noExt}.tsx`, `${noExt}.mjs`, `${r}/index.ts`, `${r}/index.tsx`]) if (rootFiles.has(c)) out.push(c);
  }
  return out;
}

const IMPORT = /(?:from\s*|import\s*\(\s*|import\s+|require\(\s*)['"]([^'"\n]+)['"]/g;
const LITERAL = /['"`]([^'"`\n$]*\.(?:ts|tsx|mjs|js|sql|ya?ml|json|sh|md)(?:#[^'"`]*)?)['"`]/g;

/** edges: file -> files it imports or names as a path. */
export function buildGraph(root = ROOT) {
  const files = [];
  for (const p of PACKAGES) {
    const d = join(root, p.dir);
    if (existsSync(d)) walk(d, files);
  }
  for (const extra of ['scripts', 'templates', '.github']) {
    const d = join(root, extra);
    if (existsSync(d)) walk(d, files);
  }
  const rel = files.map((f) => toPosix(relative(root, f)));
  const set = new Set(rel);
  const edges = new Map();
  for (const f of rel) {
    const src = readFileSync(join(root, f), 'utf8');
    const deps = new Set();
    if (/\.(ts|tsx|mjs|js)$/.test(f)) {
      for (const m of src.matchAll(IMPORT)) for (const c of resolveCandidates(m[1], f, set)) deps.add(c);
      for (const m of src.matchAll(LITERAL)) {
        const spec = m[1].replace(/#.*$/, '');
        for (const c of resolveCandidates(spec, f, set)) deps.add(c);
      }
    }
    edges.set(f, deps);
  }
  return { edges, files: rel };
}

export function testFiles(root = ROOT, files = buildGraph(root).files) {
  return PACKAGES.flatMap((p) => files.filter((f) => f.startsWith(`${p.tests}/`) && !f.slice(p.tests.length + 1).includes('/') && p.test.test(f)).map((f) => ({ file: f, pkg: p })));
}

/** The tests a set of changed files affects. `all` means every test (and says why). */
export function affectedTests(changed, root = ROOT, graph = buildGraph(root)) {
  const tests = testFiles(root, graph.files);
  const all = (reason) => ({ mode: 'all', reason, total: tests.length, selected: tests.length, tests: tests.map((t) => t.file) });
  const list = [...new Set((changed ?? []).map((f) => toPosix(String(f).trim())).filter(Boolean))];
  if (list.length === 0) return all('no file list');
  const known = new Set(graph.files);
  // Reverse edges, walked from the changed files.
  const rev = new Map();
  for (const [f, deps] of graph.edges) for (const d of deps) (rev.get(d) ?? rev.set(d, []).get(d)).push(f);
  const hit = new Set();
  for (const f of list) {
    if (GLOBAL.test(f)) return all(`${f} can affect every test`);
    if (INERT.test(f) && !known.has(f)) continue;
    if (!known.has(f)) {
      // Deleted or unknown: a test may still name it. Otherwise only the packages' own files are understood.
      if (rev.has(f)) { hit.add(f); continue; }
      if (PACKAGES.some((p) => f.startsWith(`${p.dir}/`)) || /^(scripts|templates)\//.test(f)) { if (INERT.test(f)) continue; return all(`${f} is not in the import graph`); }
      return all(`${f} is outside the packages`);
    }
    hit.add(f);
  }
  const seen = new Set(hit);
  const queue = [...hit];
  while (queue.length) for (const p of rev.get(queue.pop()) ?? []) if (!seen.has(p)) { seen.add(p); queue.push(p); }
  const chosen = new Set(tests.filter((t) => seen.has(t.file)).map((t) => t.file));
  for (const g of ALWAYS_RUN) if (tests.some((t) => t.file === g)) chosen.add(g);
  for (const t of tests) if (isScanningTest(readFileSync(join(root, t.file), 'utf8'))) chosen.add(t.file);
  const out = tests.filter((t) => chosen.has(t.file)).map((t) => t.file);
  if (out.length > tests.length * FAN_OUT_LIMIT) return all(`${out.length} of ${tests.length} tests are affected`);
  return { mode: 'selected', reason: `${list.length} changed file${list.length === 1 ? '' : 's'}`, total: tests.length, selected: out.length, tests: out };
}

/** Group a selection per workspace, paths relative to the package, for `npm test:only -w <ws> -- files`. */
export function byWorkspace(result) {
  return Object.fromEntries(PACKAGES.map((p) => [p.ws, result.tests.filter((t) => t.startsWith(`${p.dir}/`)).map((t) => t.slice(p.dir.length + 1))]));
}

function main(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  let changed = [];
  try {
    if (get('--files')) changed = readFileSync(get('--files'), 'utf8').split('\n');
    else if (get('--git')) changed = execFileSync('git', ['diff', '--name-only', get('--git')], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  } catch (err) {
    console.error(`affected-tests: ${err.message}; running everything`);
  }
  let result;
  try { result = affectedTests(changed); } catch (err) {
    console.error(`affected-tests: ${err.message}; running everything`);
    const tests = testFiles();
    result = { mode: 'all', reason: 'the selector failed', total: tests.length, selected: tests.length, tests: tests.map((t) => t.file) };
  }
  result.byWorkspace = byWorkspace(result);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
