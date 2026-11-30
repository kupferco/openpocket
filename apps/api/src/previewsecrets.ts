// Preview secrets to the host (OP #551, plan #475 Q11). Pure. OpenPocket keeps a project's preview-only secrets encrypted
// (preview_secrets) and sends them to a preview host sealed to that machine's own key: the agent makes an x25519 key pair,
// sends the public half in its heartbeat and keeps the private half in a 0600 file. Nothing readable crosses the channel
// or lands on disk. Prod secrets never go: only rows of preview_secrets are ever sent, and names that look like prod's,
// or that the workflow already owns, are refused when they are stored.
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { checkSecretName } from './extrasecrets.js';

export interface Sealed { v: 1; epk: string; iv: string; tag: string; ct: string }
const INFO = Buffer.from('openpocket-preview-secrets-v1');

const keyFor = (shared: Buffer): Buffer => Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), INFO, 32));

// Seals a JSON-able value to the machine's public key (base64 DER spki, x25519).
export function sealTo(publicKeyB64: string, value: unknown): Sealed {
  const pub = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
  if (pub.asymmetricKeyType !== 'x25519') throw new Error('The machine key is not an x25519 key.');
  const eph = generateKeyPairSync('x25519');
  const key = keyFor(diffieHellman({ privateKey: eph.privateKey, publicKey: pub }));
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return { v: 1, epk: eph.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

// The other half, used by the tests (the agent has its own copy: it is one file with no imports from here).
export function openWith(privateKeyB64: string, s: Sealed): unknown {
  const priv = createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey({ key: Buffer.from(s.epk, 'base64'), format: 'der', type: 'spki' });
  const d = createDecipheriv('aes-256-gcm', keyFor(diffieHellman({ privateKey: priv, publicKey: pub })), Buffer.from(s.iv, 'base64'));
  d.setAuthTag(Buffer.from(s.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(s.ct, 'base64')), d.final()]).toString('utf8'));
}

export const isSealed = (x: unknown): x is Sealed => !!x && typeof x === 'object' && (x as Sealed).v === 1 && ['epk', 'iv', 'tag', 'ct'].every((k) => typeof (x as Record<string, unknown>)[k] === 'string');

// Names that look like production's are never stored as preview secrets.
const PROD_NAME = /(^|_)(PROD|PRODUCTION|LIVE)(_|$)/;
export function checkPreviewSecretName(name: string): string | null {
  const bad = checkSecretName(name);
  if (bad) return bad;
  if (PROD_NAME.test(name)) return `${name} looks like a production secret. Preview hosts only get preview-only secrets; use a name without PROD or LIVE.`;
  if (name === 'APP_ENV' || name === 'PORT' || name === 'HOST' || name === 'DATABASE_URL_PROD') return `${name} is set by the preview host itself.`;
  return null;
}

// The environment a slot starts with: the project's preview secrets, then what the host sets itself. A secret can never
// override the host's own lines (APP_ENV=preview above all).
export function slotEnv(secrets: Record<string, string>, own: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(secrets)) if (!checkPreviewSecretName(k)) out[k] = v;
  return { ...out, ...own, APP_ENV: 'preview' };
}
