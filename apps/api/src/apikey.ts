// The Claude API-key engine for hosted users (OP T22, plan 4.5, decisions 22 and 23). The key is checked once,
// written straight to the user's repo as the Actions secret ANTHROPIC_API_KEY through the App's write-only
// Secrets permission, and is never stored in the database, a log or memory beyond this call. Only its last
// four characters are kept, for display. The workflow written by PR never contains the key.
import { GithubApp, GithubAppError, type Fetch, type RepoInfo } from './githubapp.js';
import { openFilesPr } from './githubsignin.js';
import { workflowText, WORKFLOW_FILE } from './onboard.js';

export const SECRET_NAME = 'ANTHROPIC_API_KEY';

export class ApiKeyError extends Error {
  constructor(public status: 400 | 502, message: string) {
    super(message);
    this.name = 'ApiKeyError';
  }
}

export const last4 = (key: string): string => key.slice(-4);
export const isSubscriptionKey = (key: string): boolean => key.startsWith('sk-ant-oat');

// Shape only (no network). A subscription token (sk-ant-oat…) is refused: hosted mode takes API keys only.
export function checkKeyShape(raw: string): string {
  const key = raw.trim();
  if (isSubscriptionKey(key)) throw new ApiKeyError(400, 'That is a Claude subscription token, which OpenPocket cannot use here. Paste a Claude API key (it starts with sk-ant-api).');
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) throw new ApiKeyError(400, 'That does not look like a Claude API key. It starts with sk-ant- and is one long line.');
  return key;
}

// One cheap call (list one model) proves the key works without spending tokens.
export async function validateKey(http: Fetch, key: string): Promise<void> {
  let res: Response;
  try {
    res = await http('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
  } catch {
    throw new ApiKeyError(502, 'Could not reach Anthropic to check the key. Try again.');
  }
  if (res.status === 401 || res.status === 403) throw new ApiKeyError(400, 'Anthropic did not accept that key. Check it and try again.');
  if (!res.ok) throw new ApiKeyError(502, 'Anthropic could not check the key right now. Try again.');
}

// The project's workflow when its coding runs use the API key: the same file, the key read from the repo secret.
export function apiKeyWorkflow(extraSecrets: string[] = []): string {
  return workflowText(extraSecrets).replace(/claude_code_oauth_token: \$\{\{ secrets\.CLAUDE_CODE_OAUTH_TOKEN \}\}/g, `anthropic_api_key: \${{ secrets.${SECRET_NAME} }}`);
}

const API = 'https://api.github.com';
const hdr = (token: string) => ({ Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket', 'Content-Type': 'application/json' });

async function seal(value: string, publicKey: string): Promise<string> {
  const sodium = (await import('libsodium-wrappers')).default;
  await sodium.ready;
  const sealed = sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(publicKey, sodium.base64_variants.ORIGINAL));
  return sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL);
}

// Write-only: the secret is sealed to the repo's public key and PUT; nothing reads it back.
export async function putRepoSecret(http: Fetch, token: string, repo: { owner: string; name: string }, name: string, value: string): Promise<void> {
  const pk = await http(`${API}/repos/${repo.owner}/${repo.name}/actions/secrets/public-key`, { headers: hdr(token) });
  const key = (await pk.json().catch(() => ({}))) as { key?: string; key_id?: string };
  if (!pk.ok || !key.key || !key.key_id) throw new GithubAppError(`http_${pk.status}`, 'Could not read the repo\'s secret key. Is the App allowed to manage secrets?');
  const res = await http(`${API}/repos/${repo.owner}/${repo.name}/actions/secrets/${name}`, {
    method: 'PUT', headers: hdr(token), body: JSON.stringify({ encrypted_value: await seal(value, key.key), key_id: key.key_id }),
  });
  if (res.status !== 201 && res.status !== 204) throw new GithubAppError(`http_${res.status}`, 'Could not store the key in the repo');
}

export async function deleteRepoSecret(http: Fetch, token: string, repo: { owner: string; name: string }, name: string): Promise<void> {
  const res = await http(`${API}/repos/${repo.owner}/${repo.name}/actions/secrets/${name}`, { method: 'DELETE', headers: hdr(token) });
  if (res.status !== 204 && res.status !== 404) throw new GithubAppError(`http_${res.status}`, 'Could not remove the key from the repo');
}

export interface KeyProject { id: number; owner: string; name: string; defaultBranch: string; installationId: number }

export interface ApiKeyStore {
  projects(userId: number): Promise<KeyProject[]>;
  setEngine(projectId: number, engine: string | null): Promise<void>;
  setDefaultEngine(userId: number, engine: string | null): Promise<void>;
  setLast4(userId: number, last4: string | null): Promise<void>;
  audit(userId: number, action: string, detail: string): Promise<void>;
}

export interface ApiKeyDeps { app: GithubApp; store: ApiKeyStore; http: Fetch; validate?: (key: string) => Promise<void> }

export interface ApiKeyResult { last4: string; projects: { name: string; prUrl: string | null }[] }

// Check the key once, write it to every one of the user's repos as a secret, write the workflow by PR, switch them to
// the claude_actions engine and remember the last four characters. The key itself goes nowhere else.
export async function saveApiKey(d: ApiKeyDeps, userId: number, raw: string): Promise<ApiKeyResult> {
  const key = checkKeyShape(raw);
  await (d.validate ?? ((k) => validateKey(d.http, k)))(key);
  const out: ApiKeyResult['projects'] = [];
  for (const p of await d.store.projects(userId)) {
    const token = await d.app.installationToken(p.installationId);
    await putRepoSecret(d.http, token, { owner: p.owner, name: p.name }, SECRET_NAME, key);
    const repo: RepoInfo = { fullName: `${p.owner}/${p.name}`, owner: p.owner, name: p.name, defaultBranch: p.defaultBranch, private: true };
    const prUrl = await openFilesPr(d.app, token, repo, {
      branch: 'openpocket/engine',
      title: 'OpenPocket: coding workflow (Claude API key)',
      body: `Adds \`.github/workflows/${WORKFLOW_FILE}\`, which runs OpenPocket's coding sessions with Claude. It reads your API key from the repository secret \`${SECRET_NAME}\`; the key is not in this file.`,
      files: [{ path: `.github/workflows/${WORKFLOW_FILE}`, text: apiKeyWorkflow() }],
    });
    await d.store.setEngine(p.id, 'claude_actions');
    out.push({ name: `${p.owner}/${p.name}`, prUrl });
  }
  await d.store.setDefaultEngine(userId, 'claude_actions');
  await d.store.setLast4(userId, last4(key));
  await d.store.audit(userId, 'connect', `claude api key (…${last4(key)}) stored as a repo secret`);
  return { last4: last4(key), projects: out };
}

// Removing the key deletes the secret from every repo and forgets the last four.
export async function removeApiKey(d: ApiKeyDeps, userId: number): Promise<number> {
  let n = 0;
  for (const p of await d.store.projects(userId)) {
    await deleteRepoSecret(d.http, await d.app.installationToken(p.installationId), { owner: p.owner, name: p.name }, SECRET_NAME);
    n += 1;
  }
  await d.store.setLast4(userId, null);
  await d.store.setDefaultEngine(userId, null);
  await d.store.audit(userId, 'disconnect', 'claude api key removed, repo secrets deleted');
  return n;
}

// Removing one project deletes its secret too (best effort: the project is going away either way).
export async function removeProjectKey(d: Pick<ApiKeyDeps, 'app' | 'http'>, p: KeyProject): Promise<void> {
  await deleteRepoSecret(d.http, await d.app.installationToken(p.installationId), { owner: p.owner, name: p.name }, SECRET_NAME);
}
