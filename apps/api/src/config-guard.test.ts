import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildConfig, ghVariableArgs, mergeEnv, parseEnv, repoVariables } from './setup.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const files = () => execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);

// Built from pieces so this file does not contain the names itself.
const j = (...p: string[]) => p.join('');
const HARDCODED = [new RegExp(j('kupfer', 'co')), new RegExp(j('dnkup', 'fer')), new RegExp(j('europe', '-west2')), new RegExp(j('viber', '-kupfer', 'co'))];
// site/index.html (the landing page) links to the project's own repository.
const SKIP = [/^site\/index\.html$/, /^docs\//, /^CLAUDE\.md$/, /package-lock\.json$/, /\.png$/, /config-guard\.test\.ts$/, /scrub\.test\.ts$/, /seed\.test\.ts$/];

test('no hardcoded owner, GCP project, region or repo name in code, workflows or scripts', () => {
  const hits: string[] = [];
  for (const f of files()) {
    if (SKIP.some((r) => r.test(f))) continue;
    let text: string;
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    text.split('\n').forEach((line, i) => { if (HARDCODED.some((r) => r.test(line))) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});

test('every environment variable the API reads is documented in .env.example', () => {
  const documented = parseEnv(readFileSync(join(root, '.env.example'), 'utf8'));
  const used = new Set<string>();
  for (const f of files().filter((x) => /^apps\/api\/src\/.*\.ts$/.test(x) && !x.endsWith('.test.ts'))) {
    for (const m of readFileSync(join(root, f), 'utf8').matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(m[1]!);
  }
  for (const generic of ['HOME', 'PATH']) used.delete(generic);
  const missing = [...used].filter((k) => !documented.has(k));
  assert.deepEqual(missing, []);
});

test('the committed config file holds no secrets and only known keys', () => {
  const c = JSON.parse(readFileSync(join(root, 'openpocket.config.json'), 'utf8'));
  assert.deepEqual(Object.keys(c).sort(), ['gcpProject', 'notifyFrom', 'owner', 'ownerName', 'region', 'repo', 'servicePrefix']);
});

test('setup: builds the config, derives the owner, defaults the prefix', () => {
  const c = buildConfig({ repo: 'acme/pocket', region: 'us-central1' });
  assert.equal(c.owner, 'acme');
  assert.equal(c.servicePrefix, 'viber');
  assert.throws(() => buildConfig({ repo: 'nope' }), /owner\/name/);
});
test('setup: merging .env never overwrites a set value and skips blanks', () => {
  const out = mergeEnv('ADMIN_PASSWORD=keep\nHOOK_SECRET=\n', { ADMIN_PASSWORD: 'new', HOOK_SECRET: 'abc', MCP_SECRET: 'm', PUBLIC_URL: '' });
  const m = parseEnv(out);
  assert.equal(m.get('ADMIN_PASSWORD'), 'keep');
  assert.equal(m.get('HOOK_SECRET'), 'abc');
  assert.equal(m.get('MCP_SECRET'), 'm');
  assert.ok(!m.has('PUBLIC_URL'));
});
test('setup: repo variables skip empty values and use gh variable set', () => {
  const c = buildConfig({ repo: 'acme/pocket', gcpProject: 'proj' });
  assert.deepEqual(repoVariables(c).map(([k]) => k), ['OPENPOCKET_REPO', 'GCP_PROJECT', 'SERVICE_PREFIX']);
  assert.deepEqual(ghVariableArgs('acme/pocket', 'GCP_PROJECT', 'proj'), ['variable', 'set', 'GCP_PROJECT', '-R', 'acme/pocket', '--body', 'proj']);
});
