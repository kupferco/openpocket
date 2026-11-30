import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AtlasRunner } from './atlasplan.js';

// Runs the Atlas CLI binary (`ATLAS_BIN`, default `atlas`) from the job runner. See docs/spikes/atlas.md.
// Arguments are passed as an array (no shell). The target URL holds a password, so it is removed from any
// error text; `ATLAS_DEV_URL` is the scratch database Atlas needs to normalise the desired schema.

const run = promisify(execFile);
const bin = () => process.env.ATLAS_BIN || 'atlas';

export const atlasAvailable = (): boolean => !!process.env.ATLAS_DEV_URL;

async function atlas(args: string[], secrets: string[]): Promise<string> {
  try {
    const { stdout } = await run(bin(), args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ATLAS_NO_UPGRADE_SUGGEST: '1' } });
    return stdout;
  } catch (err) {
    let msg = (err as { stderr?: string; message?: string }).stderr || (err as Error).message || 'atlas failed';
    for (const s of secrets) if (s) msg = msg.split(s).join('[hidden]');
    throw new Error(`Atlas failed: ${msg.slice(0, 500)}`);
  }
}

async function withSchemaFile<T>(sql: string, f: (url: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-'));
  try {
    const file = join(dir, 'schema.sql');
    await writeFile(file, sql);
    return await f(`file://${file}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const cliAtlasRunner: AtlasRunner = {
  dryRun: (uri, sql) => withSchemaFile(sql, (to) =>
    atlas(['schema', 'apply', '--url', uri, '--to', to, '--dev-url', process.env.ATLAS_DEV_URL ?? '', '--dry-run'], [uri, process.env.ATLAS_DEV_URL ?? ''])),
  apply: (uri, sql) => withSchemaFile(sql, async (to) => {
    await atlas(['schema', 'apply', '--url', uri, '--to', to, '--dev-url', process.env.ATLAS_DEV_URL ?? '', '--auto-approve'], [uri, process.env.ATLAS_DEV_URL ?? '']);
  }),
};
