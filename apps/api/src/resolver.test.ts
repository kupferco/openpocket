import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { RESOLVER_SCRIPT } from './resolver-script.js';

const root = mkdtempSync(join(tmpdir(), 'op-resolver-'));
const script = join(root, 'resolver.mjs');
writeFileSync(script, RESOLVER_SCRIPT);

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Both branches change `file` from `base` to their own text, then main is merged into the feature branch.
function scenario(name: string, file: string, base: string, ours: string, theirs: string) {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  const put = (text: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'x'); };
  put(base);
  git(dir, 'checkout', '-qb', 'feat/x');
  put(ours);
  git(dir, 'checkout', '-q', 'main');
  put(theirs);
  git(dir, 'checkout', '-q', 'feat/x');
  try { git(dir, 'merge', '--no-commit', 'main'); } catch { /* conflict expected */ }
  let out = '', code = 0;
  try { out = execFileSync('node', [script], { cwd: dir, encoding: 'utf8' }); } catch (e: any) { code = e.status; out = e.stdout; }
  return { dir, code, result: JSON.parse(out) as { resolved: string[]; unresolved: { file: string; reason: string }[]; risky: string[] } };
}

test('union merge: both sides added imports', () => {
  const r = scenario('imports', 'a.ts', "import a from 'a';\n\nexport {};\n", "import a from 'a';\nimport b from 'b';\n\nexport {};\n", "import a from 'a';\nimport c from 'c';\n\nexport {};\n");
  assert.equal(r.code, 0);
  assert.deepEqual(r.result.resolved, ['a.ts']);
  const text = readFileSync(join(r.dir, 'a.ts'), 'utf8');
  assert.match(text, /import b from 'b';\nimport c from 'c';/);
  assert.ok(!text.includes('<<<<'));
});

test('union merge: markdown bullets and css blocks', () => {
  const md = scenario('md', 'README.md', '- one\n', '- one\n- two\n', '- one\n- three\n');
  assert.equal(md.code, 0);
  assert.match(readFileSync(join(md.dir, 'README.md'), 'utf8'), /- two\n- three/);
  const css = scenario('css', 'styles.css', '.a { color: red; }\n', '.a { color: red; }\n.b { color: blue; }\n', '.a { color: red; }\n.c { color: green; }\n');
  assert.equal(css.code, 0);
  assert.match(readFileSync(join(css.dir, 'styles.css'), 'utf8'), /\.b[\s\S]*\.c/);
});

test('real logic conflicts are left alone', () => {
  const r = scenario('logic', 'service.ts', 'const x = 1;\nfoo();\n', 'const x = 1;\nif (a) foo();\n', 'const x = 1;\nif (b) foo();\n');
  assert.equal(r.code, 1);
  assert.equal(r.result.unresolved[0]?.file, 'service.ts');
  assert.deepEqual(r.result.resolved, []);
});

test('added code lines that are not list-like are not union merged', () => {
  const r = scenario('stmts', 'a.ts', 'start();\n', 'start();\nif (x) {\n  go();\n}\n', 'start();\nif (y) {\n  stop();\n}\n');
  assert.equal(r.code, 1);
});

test('generated files take main, own workflow file takes main', () => {
  const r = scenario('gen', 'docs/screenshots/a.txt', 'v0\n', 'v1\n', 'v2\n');
  assert.equal(r.code, 0);
  assert.equal(readFileSync(join(r.dir, 'docs/screenshots/a.txt'), 'utf8'), 'v2\n');
  const w = scenario('wf', '.github/workflows/openpocket.yml', 'a\n', 'b\n', 'c\n');
  assert.equal(w.code, 0);
  assert.equal(readFileSync(join(w.dir, '.github/workflows/openpocket.yml'), 'utf8'), 'c\n');
});

test('never mechanical: schema, migrations, auth, secrets, deploy config', () => {
  const files = [
    'apps/api/src/schema.sql', 'db/schema.hcl', 'atlas.hcl', 'db/migrations/001.sql', 'migration/001.ts',
    'src/auth.ts', 'src/auth/login.ts', '.env.production', 'config/secrets.ts', 'server.pem',
    '.github/workflows/deploy.yml', 'Dockerfile', 'scripts/deploy.sh', 'cloudbuild.yaml',
  ];
  for (const [i, f] of files.entries()) {
    // Pure additions on both sides: would union-merge if it were allowed.
    const r = scenario(`never${i}`, f, 'a\n', 'a\nb\n', 'a\nc\n');
    assert.equal(r.code, 1, f);
    assert.deepEqual(r.result.resolved, [], f);
    assert.deepEqual(r.result.risky, [f], f);
    assert.match(readFileSync(join(r.dir, f), 'utf8'), /<<<<<<</, `${f} must stay conflicted`);
  }
});

test('a clean list merge in a single file is fully resolved', () => {
  const r = scenario('mixed', 'a.md', '- a\n', '- a\n- b\n', '- a\n- c\n');
  assert.equal(r.code, 0);
});
