import { randomInt } from 'node:crypto';
import { pool } from './db.js';
import { safeEqual, sign } from './crypto.js';

// Out-of-band confirmation codes. A code is made when an action is first
// asked for, goes to the owner's phone through `send` and nowhere else, and is
// kept only as a hash. It is bound to a key (project, task, commit), lasts
// five minutes, works once, and dies after three wrong tries.

export const CODE_TTL_MS = 5 * 60_000;
export const MAX_WRONG = 3;

export type CodeRecord = { hash: string; attempts: number; expiresAt: number };
export interface CodeStore {
  get(key: string): Promise<CodeRecord | undefined>;
  put(key: string, rec: CodeRecord): Promise<void>;
  bump(key: string): Promise<number>; // wrong attempt; returns the new count
  remove(key: string): Promise<boolean>; // true only for the caller that removed it
}

export const pgCodeStore: CodeStore = {
  async get(key) {
    const { rows } = await pool.query('SELECT code_hash, attempts, expires_at FROM deploy_codes WHERE key = $1', [key]);
    const r = rows[0];
    return r ? { hash: r.code_hash, attempts: r.attempts, expiresAt: new Date(r.expires_at).getTime() } : undefined;
  },
  async put(key, rec) {
    await pool.query(
      `INSERT INTO deploy_codes (key, code_hash, attempts, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO UPDATE SET code_hash = $2, attempts = $3, expires_at = $4`,
      [key, rec.hash, rec.attempts, new Date(rec.expiresAt)],
    );
    await pool.query('DELETE FROM deploy_codes WHERE expires_at < now() - interval \'1 hour\'');
  },
  async bump(key) {
    const { rows } = await pool.query('UPDATE deploy_codes SET attempts = attempts + 1 WHERE key = $1 RETURNING attempts', [key]);
    return rows[0]?.attempts ?? MAX_WRONG;
  },
  async remove(key) {
    const { rowCount } = await pool.query('DELETE FROM deploy_codes WHERE key = $1', [key]);
    return (rowCount ?? 0) > 0;
  },
};

export function memoryCodeStore(): CodeStore {
  const m = new Map<string, CodeRecord>();
  return {
    get: async (k) => m.get(k),
    put: async (k, r) => void m.set(k, r),
    bump: async (k) => {
      const r = m.get(k);
      if (!r) return MAX_WRONG;
      r.attempts += 1;
      return r.attempts;
    },
    remove: async (k) => m.delete(k),
  };
}

const hashOf = (key: string, code: string) => sign(`code:${key}:${code}`);

export type Issued = { ok: true; code: string } | { ok: false; reason: 'locked' | 'send_failed' };

// Makes a code and hands it to `send`. If sending fails, the code is thrown
// away and the caller must refuse. After three wrong tries, no new code is
// made until the old one would have expired, so asking again can't reset the count.
export async function issueCode(
  key: string,
  send: (code: string) => Promise<void>,
  store: CodeStore = pgCodeStore,
  now = Date.now(),
): Promise<Issued> {
  const old = await store.get(key);
  const live = old && old.expiresAt > now ? old : undefined;
  if (live && live.attempts >= MAX_WRONG) return { ok: false, reason: 'locked' };
  const code = String(randomInt(0, 10000)).padStart(4, '0');
  await store.put(key, { hash: hashOf(key, code), attempts: live?.attempts ?? 0, expiresAt: now + CODE_TTL_MS });
  try {
    await send(code);
  } catch {
    await store.remove(key).catch(() => undefined);
    return { ok: false, reason: 'send_failed' };
  }
  return { ok: true, code };
}

export type Checked = 'ok' | 'wrong' | 'locked' | 'expired' | 'none';

export async function checkCode(key: string, given: string | undefined, store: CodeStore = pgCodeStore, now = Date.now()): Promise<Checked> {
  const rec = await store.get(key);
  if (!rec) return 'none';
  if (rec.expiresAt <= now) {
    await store.remove(key);
    return 'expired';
  }
  if (rec.attempts >= MAX_WRONG) return 'locked';
  const g = (given ?? '').replace(/\D/g, '');
  if (g.length === 4 && safeEqual(hashOf(key, g), rec.hash)) {
    return (await store.remove(key)) ? 'ok' : 'none'; // single use, even if two calls race
  }
  const n = await store.bump(key);
  return n >= MAX_WRONG ? 'locked' : 'wrong';
}
