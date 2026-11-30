// npm run setup: writes openpocket.config.json (committed, non-secret) and
// .env (secrets, never committed), and sets the GitHub repo variables with gh.
import { createInterface } from 'node:readline/promises';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG_PATH, readFileConfig } from './fileconfig.js';
import { buildConfig, ghVariableArgs, mergeEnv, parseEnv, randomSecret, repoVariables } from './setup.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const envPath = join(root, '.env');
const rl = createInterface({ input: process.stdin, output: process.stdout });

async function ask(label: string, current = '', secret = false): Promise<string> {
  const shown = secret ? (current ? ' (Enter to keep current)' : '') : current ? ` [${current}]` : '';
  const a = (await rl.question(`${label}${shown}: `)).trim();
  return a || current;
}

function detectRepo(): string {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).trim();
    return /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1] ?? '';
  } catch { return ''; }
}

const old = readFileConfig();
console.log('OpenPocket setup. Enter keeps what is shown in [brackets]. Nothing here is a secret except the .env part.\n');
const cfg = buildConfig({
  repo: await ask('This instance\'s GitHub repo (owner/name)', old.repo || detectRepo()),
  ownerName: await ask('How messages should refer to you (blank: "the owner")', old.ownerName),
  notifyFrom: await ask('Sender for notification emails (blank: email off)', old.notifyFrom),
  servicePrefix: await ask('Name prefix for services and secrets', old.servicePrefix || 'viber'),
  gcpProject: await ask('Google Cloud project id (blank if not hosting on Cloud Run)', old.gcpProject),
  region: await ask('Google Cloud region (e.g. us-central1)', old.region),
});
writeFileSync(DEFAULT_CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
console.log(`Wrote ${DEFAULT_CONFIG_PATH}`);

const have = parseEnv(existsSync(envPath) ? readFileSync(envPath, 'utf8') : '');
const values: Record<string, string> = {
  ENCRYPTION_KEY: randomSecret('base64'), MCP_SECRET: randomSecret('hex'), HOOK_SECRET: randomSecret('hex'),
};
for (const [name, label] of [
  ['DATABASE_URL', 'Postgres connection string'], ['PUBLIC_URL', 'Public URL of this instance'],
  ['ADMIN_PASSWORD', 'Admin password for the web app'], ['GITHUB_TOKEN', 'GitHub fine-grained token'],
  ['CLAUDE_OAUTH_TOKEN', 'Claude token (claude setup-token)'],
] as const) {
  values[name] = await ask(label, have.get(name) ?? '', name !== 'DATABASE_URL' && name !== 'PUBLIC_URL');
}
writeFileSync(envPath, mergeEnv(existsSync(envPath) ? readFileSync(envPath, 'utf8') : '', values), { mode: 0o600 });
console.log(`Wrote ${envPath} (only values that were empty; it is not committed)`);

if (cfg.repo && (await ask('Set the GitHub repo variables with gh now? (y/n)', 'y')).toLowerCase().startsWith('y')) {
  for (const [name, value] of repoVariables(cfg)) {
    try { execFileSync('gh', ghVariableArgs(cfg.repo, name, value), { stdio: 'inherit' }); console.log(`  set ${name}`); }
    catch { console.log(`  could not set ${name}. Is gh installed and signed in with repo admin?`); }
  }
}
rl.close();
