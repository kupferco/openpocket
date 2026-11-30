import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Token vault (OP T9). Envelope encryption with AES-256-GCM: a per-record data
// key encrypts the secret, and a key-encryption key (KEK, from ENCRYPTION_KEY)
// wraps the data key. A sealed value is
//   v<version>.<wrapIv>.<wrapTag>.<wrappedKey>.<iv>.<tag>.<body>   (base64 parts)
// The version says which KEK wrapped the data key, so a KEK can be rotated by
// re-wrapping the small data key without touching the secret itself.

export interface Keyring {
  current: number;
  keys: Map<number, Buffer>;
}

const b64 = (b: Buffer) => b.toString('base64');
const unb64 = (s: string) => Buffer.from(s, 'base64');

function checkKey(k: Buffer, label: string): Buffer {
  if (k.length !== 32) throw new Error(`${label} must be 32 bytes, base64-encoded`);
  return k;
}

// ENCRYPTION_KEY is the current KEK, at ENCRYPTION_KEY_VERSION (default 1).
// ENCRYPTION_KEYS_OLD is "version:base64,version:base64" for KEKs that older
// records may still be wrapped with, until a rotation has re-wrapped them.
export function keyringFromEnv(env: NodeJS.ProcessEnv = process.env): Keyring {
  const current = Number(env.ENCRYPTION_KEY_VERSION || 1);
  if (!Number.isInteger(current) || current < 1) throw new Error('ENCRYPTION_KEY_VERSION must be a positive integer');
  const keys = new Map<number, Buffer>();
  keys.set(current, checkKey(unb64(env.ENCRYPTION_KEY ?? ''), 'ENCRYPTION_KEY'));
  for (const part of (env.ENCRYPTION_KEYS_OLD ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [v, k] = part.split(':');
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || !k) throw new Error('ENCRYPTION_KEYS_OLD must look like "1:<base64>,2:<base64>"');
    if (n === current) throw new Error('ENCRYPTION_KEYS_OLD repeats the current key version');
    keys.set(n, checkKey(unb64(k), `ENCRYPTION_KEYS_OLD version ${n}`));
  }
  return { current, keys };
}

let envRing: Keyring | undefined;
const ring = (r?: Keyring) => r ?? (envRing ??= keyringFromEnv());

function aesSeal(key: Buffer, plain: Buffer, aad: string): [Buffer, Buffer, Buffer] {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return [iv, c.getAuthTag(), body];
}

function aesOpen(key: Buffer, iv: Buffer, tag: Buffer, body: Buffer, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]);
}

// `context` (for example "github:42:access") is authenticated, not stored:
// a sealed value copied into another record or column fails to open.
export function seal(plain: string, context = '', keyring?: Keyring): string {
  const r = ring(keyring);
  const kek = r.keys.get(r.current)!;
  const dataKey = randomBytes(32);
  const [iv, tag, body] = aesSeal(dataKey, Buffer.from(plain, 'utf8'), context);
  const [wrapIv, wrapTag, wrapped] = aesSeal(kek, dataKey, `${r.current}|${context}`);
  return [`v${r.current}`, b64(wrapIv), b64(wrapTag), b64(wrapped), b64(iv), b64(tag), b64(body)].join('.');
}

interface Parts {
  version: number;
  wrapIv: Buffer;
  wrapTag: Buffer;
  wrapped: Buffer;
  rest: string[];
}

function parse(sealed: string): Parts {
  const p = sealed.split('.');
  const m = /^v(\d+)$/.exec(p[0] ?? '');
  if (!m || p.length !== 7 || p.slice(1).some((x) => !x)) throw new Error('Malformed sealed value');
  return { version: Number(m[1]), wrapIv: unb64(p[1]!), wrapTag: unb64(p[2]!), wrapped: unb64(p[3]!), rest: p.slice(4) };
}

function unwrap(x: Parts, context: string, r: Keyring): Buffer {
  const kek = r.keys.get(x.version);
  if (!kek) throw new Error(`No key for version ${x.version}`);
  return aesOpen(kek, x.wrapIv, x.wrapTag, x.wrapped, `${x.version}|${context}`);
}

export function open(sealed: string, context = '', keyring?: Keyring): string {
  const r = ring(keyring);
  const x = parse(sealed);
  const dataKey = unwrap(x, context, r);
  const [iv, tag, body] = x.rest.map(unb64) as [Buffer, Buffer, Buffer];
  return aesOpen(dataKey, iv, tag, body, context).toString('utf8');
}

export function sealVersion(sealed: string): number {
  return parse(sealed).version;
}

// Re-wrap the data key under the current KEK. The secret itself is not
// decrypted or re-encrypted. Already-current values come back unchanged.
export function rewrap(sealed: string, context = '', keyring?: Keyring): string {
  const r = ring(keyring);
  const x = parse(sealed);
  if (x.version === r.current) return sealed;
  const dataKey = unwrap(x, context, r);
  const [wrapIv, wrapTag, wrapped] = aesSeal(r.keys.get(r.current)!, dataKey, `${r.current}|${context}`);
  return [`v${r.current}`, b64(wrapIv), b64(wrapTag), b64(wrapped), ...x.rest].join('.');
}
