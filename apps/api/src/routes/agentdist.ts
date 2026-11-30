// The machine agent, served by OpenPocket itself (OP #524): GET /agent.tgz and GET /agent/version, always the build that
// matches this server. Public on purpose: the install runs before the machine has a credential; pairing needs the code.
import { Router } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dist = process.env.AGENT_DIST ?? new URL('../../../agent/dist', import.meta.url).pathname;

export const agentDist = Router();
agentDist.get('/agent.tgz', (_req, res) => {
  const f = path.join(dist, 'agent.tgz');
  if (!existsSync(f)) return void res.status(404).json({ error: 'The agent package is not part of this build.' });
  res.setHeader('Cache-Control', 'no-cache');
  res.type('application/gzip').sendFile('agent.tgz', { root: dist }); // root: a dot folder above it (~/.openpocket/work) must not 404
});
agentDist.get('/agent/version', (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-cache'); res.json(JSON.parse(readFileSync(path.join(dist, 'version.json'), 'utf8'))); } catch { res.status(404).json({ error: 'The agent package is not part of this build.' }); }
});
