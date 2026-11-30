import { randomBytes } from 'node:crypto';
import type { FileConfig } from './fileconfig.js';
import { splitRepo } from './fileconfig.js';

// Pure parts of `npm run setup`: what gets written to openpocket.config.json,
// .env and the GitHub repo variables. The prompts live in setup-cli.ts.

const CONFIG_KEYS: Array<keyof FileConfig> = ['repo', 'owner', 'ownerName', 'notifyFrom', 'servicePrefix', 'gcpProject', 'region'];

// Derives owner from repo, drops blanks, keeps a stable key order.
export function buildConfig(answers: FileConfig): Record<string, string> {
  const out: Record<string, string> = {};
  const owner = answers.owner?.trim() || (answers.repo ? splitRepo(answers.repo.trim())?.owner : undefined) || '';
  for (const k of CONFIG_KEYS) {
    const v = k === 'owner' ? owner : (answers[k] ?? '').trim();
    out[k] = v;
  }
  if (!out.servicePrefix) out.servicePrefix = 'viber';
  if (out.repo && !splitRepo(out.repo)) throw new Error(`"${out.repo}" is not owner/name.`);
  return out;
}

export function parseEnv(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split('\n')) {
    const x = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (x) m.set(x[1]!, x[2]!.replace(/\s+#.*$/, ''));
  }
  return m;
}

// Adds missing keys to an existing .env text. Never overwrites a value that is already set.
export function mergeEnv(current: string, values: Record<string, string>): string {
  const have = parseEnv(current);
  let text = current && !current.endsWith('\n') ? current + '\n' : current;
  for (const [k, v] of Object.entries(values)) {
    if (!v || have.get(k)) continue;
    const re = new RegExp(`^${k}=.*$`, 'm');
    text = re.test(text) ? text.replace(re, `${k}=${v}`) : `${text}${k}=${v}\n`;
  }
  return text;
}

export function randomSecret(kind: 'hex' | 'base64'): string {
  return kind === 'hex' ? randomBytes(24).toString('hex') : randomBytes(32).toString('base64');
}

// Repo variables the workflows and deploy.sh read. Empty ones are not set.
export function repoVariables(c: Record<string, string | undefined>): Array<[string, string]> {
  const pairs: Array<[string, string]> = [
    ['OPENPOCKET_REPO', c.repo ?? ''], ['GCP_PROJECT', c.gcpProject ?? ''], ['GCP_REGION', c.region ?? ''], ['SERVICE_PREFIX', c.servicePrefix ?? ''],
  ];
  return pairs.filter(([, v]) => v);
}

export function ghVariableArgs(repo: string, name: string, value: string): string[] {
  return ['variable', 'set', name, '-R', repo, '--body', value];
}
