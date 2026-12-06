// OP #724: sign and set up keys for agent updates. Run on the owner's own computer, never on the server or in CI.
//   node scripts/agent-sign.mjs keygen <private-key-file>   makes an Ed25519 key; prints the public key for TRUSTED_KEYS
//   node scripts/agent-sign.mjs sign <private-key-file>     signs apps/agent/openpocket-agent.mjs -> apps/agent/signature.json
//   node scripts/agent-sign.mjs verify                      checks the committed signature against TRUSTED_KEYS
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'agent');
const agentFile = join(dir, 'openpocket-agent.mjs');
const sigFile = join(dir, 'signature.json');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const spkiOf = (pub) => pub.export({ type: 'spki', format: 'der' }).toString('base64');

const [cmd, keyPath] = process.argv.slice(2);
if (cmd === 'keygen') {
  if (!keyPath) throw new Error('Usage: keygen <private-key-file>');
  if (existsSync(keyPath)) throw new Error(`${keyPath} exists; not overwriting.`);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  chmodSync(keyPath, 0o600);
  console.log(`Private key written to ${keyPath}. Keep it off the server, off GitHub and off CI; back it up.`);
  console.log(`Public key (add to TRUSTED_KEYS in apps/agent/openpocket-agent.mjs):\n${spkiOf(publicKey)}`);
} else if (cmd === 'sign') {
  if (!keyPath) throw new Error('Usage: sign <private-key-file>');
  const priv = createPrivateKey(readFileSync(keyPath));
  const file = readFileSync(agentFile);
  const version = /export const VERSION = '([^']+)'/.exec(file.toString('utf8'))?.[1];
  if (!version) throw new Error('No VERSION in the agent file.');
  const fileSha = sha(file);
  const spki = spkiOf(createPublicKey(priv));
  const sig = sign(null, Buffer.from(`openpocket-agent/v1\n${version}\n${fileSha}`), priv).toString('base64');
  writeFileSync(sigFile, JSON.stringify({ version, sha256: fileSha, keyId: sha(Buffer.from(spki, 'base64')).slice(0, 16), sig }, null, 2) + '\n');
  console.log(`Signed agent ${version} -> apps/agent/signature.json. Commit it with the agent file.`);
} else if (cmd === 'verify') {
  const { verifyAgentSignature, TRUSTED_KEYS } = await import(pathToFileURL(agentFile).href);
  const r = verifyAgentSignature(readFileSync(agentFile), existsSync(sigFile) ? JSON.parse(readFileSync(sigFile, 'utf8')) : null, TRUSTED_KEYS);
  console.log(r.ok ? 'Signature is valid.' : `Not valid: ${r.reason}`);
  process.exit(r.ok ? 0 : 1);
} else throw new Error('Use keygen, sign or verify.');
