// Builds the machine agent package (OP #524): apps/agent/dist/agent.tgz + version.json.
// OpenPocket serves these itself (GET /agent.tgz, /agent/version); nothing is published to npm.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'agent');
const dist = join(dir, 'dist');
const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const src = readFileSync(join(dir, 'openpocket-agent.mjs'), 'utf8');
const inFile = /export const VERSION = '([^']+)'/.exec(src)?.[1];
if (inFile !== pkg.version) throw new Error(`apps/agent/package.json says ${pkg.version} but openpocket-agent.mjs says ${inFile}: make them the same.`);

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const out = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', dist], { cwd: dir, encoding: 'utf8' }));
renameSync(join(dist, out[0].filename), join(dist, 'agent.tgz'));
const sha256 = createHash('sha256').update(readFileSync(join(dist, 'agent.tgz'))).digest('hex');
writeFileSync(join(dist, 'version.json'), JSON.stringify({ version: pkg.version, sha256 }));
console.log(`agent ${pkg.version} -> apps/agent/dist/agent.tgz`);
