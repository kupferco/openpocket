import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { envWithAlias } from './legacy.js';
import { parseAgentNote, parseAgentSafe, parseAgentSteps, parsePreviewPath } from './deeplink.js';
import { parseMarker } from './manual.js';
import { claudeBlock, withClaudeBlock } from './onboard.js';
import { hasTaskPrefix, prefixTitle, titleIsTask } from './tasktitle.js';

// Built from pieces so this file's own aliases are the only place the old name shows.
const OLD = ['Vi', 'ber'].join('');
const old = OLD.toLowerCase();

test('env alias: new name wins, old name still works', () => {
  const O = `${OLD.toUpperCase()}_X`;
  assert.equal(envWithAlias({ OPENPOCKET_X: 'new', [O]: 'old' }, 'OPENPOCKET_X'), 'new');
  assert.equal(envWithAlias({ [O]: 'old' }, 'OPENPOCKET_X'), 'old');
  assert.equal(envWithAlias({ OPENPOCKET_X: '', [O]: 'old' }, 'OPENPOCKET_X'), 'old');
  assert.equal(envWithAlias({}, 'OPENPOCKET_X'), undefined);
});

test('task titles: the old prefix is recognised and replaced, never doubled', () => {
  assert.equal(prefixTitle(7, `${OLD} #7: Do it`), 'OpenPocket #7: Do it');
  assert.ok(hasTaskPrefix(`${OLD} #7: Do it`));
  assert.ok(titleIsTask(`${OLD} #7: Do it`, 7));
  assert.ok(titleIsTask('OpenPocket #7: Do it', 7));
  assert.ok(!titleIsTask('OpenPocket #70: Do it', 7));
});

test('final answer lines: both prefixes are read', () => {
  for (const p of ['OpenPocket', OLD]) {
    const a = `Done.\n${p}-Todo: Hard refresh.\n${p}-Step: Run \`ls\`\n${p}-Safe: Safe to merge.\n${p}-Preview-Path: /settings`;
    assert.equal(parseAgentNote(a), 'Hard refresh.');
    assert.deepEqual(JSON.parse(parseAgentSteps(a)!), ['Run `ls`']);
    assert.equal(parseAgentSafe(a), 'Safe to merge.');
    assert.equal(parsePreviewPath(a), '/settings');
  }
});

test('manual marker: both spellings are read', () => {
  assert.equal(parseMarker('x\n::openpocket-manual::needs you')?.reason, 'needs you');
  assert.equal(parseMarker(`x\n::${old}-manual::needs you`)?.reason, 'needs you');
});

test('CLAUDE.md: an old marked block is replaced by the new one', () => {
  const before = `# Notes\n\n<!-- ${old}:start -->\nold rules\n<!-- ${old}:end -->\n`;
  const after = withClaudeBlock(before, 'acme/pocket');
  assert.ok(!after.includes('old rules'));
  assert.ok(after.includes('<!-- openpocket:start -->'));
  assert.equal(after.split('<!-- openpocket:start -->').length, 2);
  assert.ok(claudeBlock('the owner', 'acme/pocket').includes('OPENPOCKET_URL'));
});

// config.ts reads the environment once at import: run it in its own process.
function boot(env: Record<string, string>): { environment: string; repo: string; stderr: string } {
  const out = execFileSync('npx', ['tsx', '--input-type=module', '-e', `const { config } = await import('./src/config.ts'); console.log(JSON.stringify({ environment: config.environment, repo: config.openpocketRepo }));`], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', DATABASE_URL: 'postgres://u:p@localhost/db',
      ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), ADMIN_PASSWORD: 'x', MCP_SECRET: 'x', HOOK_SECRET: 'x', GITHUB_TOKEN: 'x', CLAUDE_OAUTH_TOKEN: 'x',
      ...env,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { ...JSON.parse(out.trim().split('\n').pop()!), stderr: '' };
}

test('an instance configured with only the old env names still boots', () => {
  const r = boot({ [`${OLD.toUpperCase()}_ENV`]: 'staging', [`${OLD.toUpperCase()}_REPO`]: 'acme/pocket' });
  assert.equal(r.environment, 'staging');
  assert.equal(r.repo, 'acme/pocket');
});

test('the new env names work and win over the old ones', () => {
  const r = boot({ OPENPOCKET_ENV: 'staging', [`${OLD.toUpperCase()}_ENV`]: 'production', OPENPOCKET_REPO: 'acme/new' });
  assert.equal(r.environment, 'staging');
  assert.equal(r.repo, 'acme/new');
});

// The old name may only remain in the alias layer, in live infrastructure names
// (services, secrets, databases, labels, the staging environment) and in history notes.
const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const ALLOWED_FILES = [/^CLAUDE\.md$/, /^docs\/diagnoses\//, /^docs\/plans\//, /^README\.md$/, /scrub\.test\.ts$/, /\.png$/, /legacy\.test\.ts$/, /apps\/api\/src\/legacy\.ts$/, /^\.github\/workflows\/viber\.yml$/, /config-guard\.test\.ts$/, /taskrefdb\.test\.ts$/, /^docs\/move-to-openpocket\.md$/];
const INFRA = new RegExp(
  [
    `${old}-viber-staging`, `${old}_${old}_staging`, `${old}-staging`, `${old}_staging`, `${old}-preview`, `${old}_preview`,
    `${old}-[a-z0-9]+-[a-z]+\\.a\\.run\\.app`, `${old}-task=`, `${old}-branch=`, `${old}_ui`, `POSTGRES_USER: ${old}`, `POSTGRES_PASSWORD: ${old}`, `-U ${old}`,
    `postgres://${old}:${old}@`, `postgres://${old}@`, `/${old}\\?sslmode`, `'${old}'`, `"${old}"`, `:-${old}\\}`, `default ${old}\\b`,
    `\\(OpenPocket\\|${OLD}\\)-Task`, `inputs\\.${old}-url`, `${old}-url:`, `${old}_theme`, `\\$\\{${old.toUpperCase()}_ENV`,
    `secrets\\.${old.toUpperCase()}_(?:URL|HOOK_SECRET|PUSH_TOKEN)`,
  ].join('|'),
  'g',
);

test('the old name appears only in the alias layer, live infrastructure names and history', () => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const hits: string[] = [];
  for (const f of files) {
    if (ALLOWED_FILES.some((r) => r.test(f))) continue;
    let text: string;
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    text.split('\n').forEach((line, i) => { if (line.replace(INFRA, '').toLowerCase().includes(old)) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});
