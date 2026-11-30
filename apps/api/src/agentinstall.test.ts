// OP #524: the exact command the Machines page shows must install and start the agent, with no npm registry involved.
// Builds the tarball, serves it from the real route on a local port, and runs the command's `npx -y <url>/agent.tgz`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { installCommandFor } from './machines.js';

const root = new URL('../../../', import.meta.url).pathname;

test('the command on the Machines page installs from the server and starts the agent', async () => {
  execFileSync('node', ['scripts/build-agent.mjs'], { cwd: root, stdio: 'pipe' });
  process.env.AGENT_DIST = join(root, 'apps/agent/dist');
  const { agentDist } = await import('./routes/agentdist.js');
  const app = express().use(agentDist);
  const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const command = installCommandFor(url, 'ABCDE-12345');
    assert.match(command, /^npx -y \S+\/agent\.tgz pair --url \S+ --code ABCDE-12345$/);
    const [bin, ...args] = command.split(' ');
    const i = args.indexOf('pair');
    // Same install step as the command (fresh cache), with --version in place of pair.
    const home = mkdtempSync(join(tmpdir(), 'op-agent-test-'));
    // Async: this process is also the server the install downloads from.
    const { stdout: out } = await promisify(execFile)(bin!, [...args.slice(0, i), '--version'], { cwd: home, encoding: 'utf8', env: { ...process.env, npm_config_cache: join(home, 'cache') }, timeout: 120_000 });
    const version = (JSON.parse(readFileSync(join(root, 'apps/agent/package.json'), 'utf8')) as { version: string }).version;
    assert.equal(out.trim().split('\n').pop(), version);
    const info = await (await fetch(`${url}/agent/version`)).json() as { version: string };
    assert.equal(info.version, version);
  } finally { server.close(); }
});
