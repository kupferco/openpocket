// OP #759: checks always run (no path filter anywhere); the deploy job decides, as its first step, whether the merge changed the app.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('../../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');
const FILES = ['.github/workflows/deploy.yml', 'templates/deploy-cloudrun.yml'];
const JOBS: Record<string, string> = { '.github/workflows/deploy.yml': 'deploy', 'templates/deploy-cloudrun.yml': 'production' };

function jobText(yml: string, job: string): string {
  const m = yml.match(new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|\\n*$)`));
  assert.ok(m, `job ${job} exists`);
  return m![1]!;
}

/** Runs the "Did this merge change the app?" step with a fake `gh` that lists the given changed files. */
function runStep(file: string, changed: string[] | null) {
  const yml = read(file);
  const nonApp = yml.match(/OPENPOCKET_NON_APP_FILES: '([^']*)'/)![1]!;
  const job = jobText(yml, JOBS[file]!);
  const step = job.match(/- name: Did this merge change the app\?[\s\S]*?run: \|\n([\s\S]*?)(?=\n      [#-] |\n      - |$)/)![1]!;
  const script = step.split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n').replaceAll('${{ github.repository }}', 'o/r').replaceAll('${{ github.sha }}', 'abc');
  const dir = mkdtempSync(join(tmpdir(), 'ntd-'));
  writeFileSync(join(dir, 'gh'), changed === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\nprintf '%s\\n' ${changed.map((f) => `'${f}'`).join(' ')}\n`);
  chmodSync(join(dir, 'gh'), 0o755);
  const env = { PATH: `${dir}:${process.env.PATH}`, OPENPOCKET_NON_APP_FILES: nonApp, GITHUB_OUTPUT: join(dir, 'out'), GITHUB_ENV: join(dir, 'env'), GITHUB_STEP_SUMMARY: join(dir, 'sum') };
  for (const f of ['out', 'env', 'sum']) writeFileSync(join(dir, f), '');
  execFileSync('bash', ['-c', script], { env });
  return { out: readFileSync(join(dir, 'out'), 'utf8'), env: readFileSync(join(dir, 'env'), 'utf8'), summary: readFileSync(join(dir, 'sum'), 'utf8') };
}

test('no workflow has a path filter, and no docs-only skip is left in the checks', () => {
  for (const f of [...FILES, '.github/workflows/openpocket.yml', 'templates/static-preview.yml', 'templates/preview-callback.yml']) {
    assert.doesNotMatch(read(f), /^\s*paths(-ignore)?:/m, `${f} has no paths filter`);
  }
  const deploy = read(FILES[0]!);
  assert.doesNotMatch(deploy, /why="docs"/);
  assert.doesNotMatch(deploy, /why\}\}" = docs/);
  assert.doesNotMatch(read(FILES[1]!), /needs\.changes|^  changes:/m);
});

test('a docs-only change still runs the checks and the deploy job reports "nothing to deploy"', () => {
  for (const f of FILES) {
    const r = runStep(f, ['docs/plans/1/plan.md', 'README.md']);
    assert.match(r.out, /outcome=nothing_to_deploy/, f);
    assert.match(r.out, /deploy=false/, f);
    assert.match(r.env, /CAN_DEPLOY=false/, f);
    assert.match(r.summary, /Nothing to deploy/, f);
  }
  // the checks run: the `check` job (and its needs) has no condition about changed files
  const deploy = read(FILES[0]!);
  assert.doesNotMatch(jobText(deploy, 'check'), /changed|paths/);
  assert.doesNotMatch(jobText(read(FILES[1]!), 'check'), /needs\.changes|code ==/);
});

test('an app file, a mixed change or an unreadable file list deploys', () => {
  for (const f of FILES) {
    for (const files of [['apps/api/src/a.ts'], ['README.md', 'apps/web/x.tsx'], null]) {
      const r = runStep(f, files);
      assert.match(r.out, /outcome=deploy\b/, `${f} ${files}`);
      assert.match(r.out, /deploy=true/);
      assert.equal(r.env, '');
    }
  }
});

test('the job exposes the outcome, the step is the first one, and every deploy step waits for it', () => {
  for (const f of FILES) {
    const job = jobText(read(f), JOBS[f]!);
    assert.match(job, /outputs:\n\s+outcome: \$\{\{ steps\.changes\.outputs\.outcome \}\}/, f);
    const firstStep = job.slice(job.indexOf('    steps:\n') + 11).match(/- (name|uses): ([^\n]*)/)![2];
    assert.equal(firstStep, 'Did this merge change the app?', f);
  }
  const prod = jobText(read(FILES[1]!), 'production');
  for (const m of prod.matchAll(/- (?:uses: (google-github-actions|actions\/checkout)|name: (Deploy to production|Tell OpenPocket[^\n]*))[^\n]*\n([^\n]*\n)/g)) {
    assert.match(m[0] + prod.slice(m.index! + m[0].length, m.index! + m[0].length + 80), /steps\.changes\.outputs\.deploy == 'true'/);
  }
});
