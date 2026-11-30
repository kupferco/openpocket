// Per-project extra secrets passed to task sessions, and the guard against a re-sync
// silently dropping env lines a person added to the workflow by hand.

// Names the workflow already passes itself. Listing one would shadow or leak it.
import { LEGACY_SECRET_NAMES } from './legacy.js';

export const STANDARD_SECRETS = [
  ...LEGACY_SECRET_NAMES,
  'CLAUDE_CODE_OAUTH_TOKEN',
  'XAI_API_KEY',
  'GITHUB_TOKEN',
  'OPENPOCKET_URL',
  'OPENPOCKET_HOOK_SECRET',
  'OPENPOCKET_PUSH_TOKEN',
  'PREVIEW_TEST_PASSWORD',
];

// Env names the template sets itself; also not allowed as extras.
const TEMPLATE_ENV = ['BRANCH', 'BASE', 'FROM', 'WEB_RULES', 'GH_TOKEN', 'PUSH_TOKEN'];

const NAME = /^[A-Z][A-Z0-9_]*$/;

export function checkSecretName(name: string): string | null {
  if (!NAME.test(name)) return `"${name}" is not a valid secret name: use A-Z, 0-9 and underscore, starting with a letter.`;
  if (name.length > 100) return `"${name.slice(0, 20)}…" is too long.`;
  if (name.startsWith('GITHUB_')) return `${name}: GitHub does not allow secret names starting with GITHUB_.`;
  if (STANDARD_SECRETS.includes(name) || TEMPLATE_ENV.includes(name)) return `${name} is already passed by the workflow.`;
  return null;
}

// Names only, never values. Throws with the first problem.
export function parseExtraSecrets(names: string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const bad = checkSecretName(name);
    if (bad) throw new Error(bad);
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

const ANCHOR = '      FROM: ${{ inputs.base }}\n';

// The template text with one `NAME: ${{ secrets.NAME }}` line per extra in the job env.
export function withExtraSecrets(template: string, extras: string[]): string {
  if (extras.length === 0) return template;
  if (!template.includes(ANCHOR)) throw new Error('The workflow template has no place for extra secrets.');
  const lines = extras.map((n) => `      ${n}: \${{ secrets.${n} }}\n`).join('');
  return template.replace(ANCHOR, `${ANCHOR}      # Extra secrets for this project, set on the Projects page. The session sees them as environment variables.\n${lines}`);
}

// Top-level keys of the first job's `env:` block.
export function jobEnvKeys(workflow: string): string[] {
  const lines = workflow.split('\n');
  const start = lines.findIndex((l) => /^ {4}env:\s*$/.test(l));
  if (start < 0) return [];
  const keys: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    const indent = l.length - l.trimStart().length;
    if (indent <= 4) break;
    const m = /^ {6}([A-Za-z_][A-Za-z0-9_]*):/.exec(l);
    if (m) keys.push(m[1]!);
  }
  return keys;
}

// Env names in the file on main that the new text would not have: lines a person added.
export function droppedEnv(current: string | null, next: string): string[] {
  if (!current) return [];
  const keep = new Set(jobEnvKeys(next));
  return jobEnvKeys(current).filter((k) => !keep.has(k));
}

export function droppedMessage(names: string[]): string {
  return `Re-sync removed: ${names.join(', ')}`;
}
