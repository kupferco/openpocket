import { readFileSync } from 'node:fs';

// The committed, non-secret settings in openpocket.config.json (repo root).
// Environment variables always win; secrets never belong in this file.
export interface FileConfig {
  /** GitHub owner of this instance's own repo. */
  owner?: string;
  /** This instance's own repo, "owner/name". Default: GITHUB_REPOSITORY. */
  repo?: string;
  /** Sender for notification emails. */
  notifyFrom?: string;
  /** How messages and the apps' CLAUDE.md refer to the person who runs this instance. */
  ownerName?: string;
  /** Cloud Run service, secret and preview name prefix. Default "viber". */
  servicePrefix?: string;
  gcpProject?: string;
  region?: string;
}

const KEYS: Array<keyof FileConfig> = ['owner', 'repo', 'notifyFrom', 'ownerName', 'servicePrefix', 'gcpProject', 'region'];

export const DEFAULT_CONFIG_PATH = new URL('../../../openpocket.config.json', import.meta.url).pathname;

// A missing file is fine (everything then comes from env). A broken one is an error.
export function readFileConfig(path = process.env.OPENPOCKET_CONFIG || DEFAULT_CONFIG_PATH): FileConfig {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch { return {}; }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (e) { throw new Error(`${path} is not valid JSON: ${(e as Error).message}`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${path} must be a JSON object.`);
  const out: FileConfig = {};
  for (const k of KEYS) {
    const v = (parsed as Record<string, unknown>)[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return out;
}

// env > file > default. Empty strings count as unset.
export function pick(env: string | undefined, file: string | undefined, fallback = ''): string {
  return env?.trim() || file || fallback;
}

// "owner/name" from a repo setting, or null when it is not one.
export function splitRepo(repo: string): { owner: string; name: string } | null {
  const m = /^([A-Za-z0-9-_.]+)\/([A-Za-z0-9-_.]+)$/.exec(repo);
  return m ? { owner: m[1]!, name: m[2]! } : null;
}
