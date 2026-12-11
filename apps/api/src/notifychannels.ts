import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';

// Per-user notification channels (OP T17). Single mode keeps the global NTFY_TOPIC and
// NOTIFY_EMAIL; multi mode reads the user's own row, created on first use with a
// generated secret topic.

export interface Channels {
  ntfyTopic: string;
  email: string | null;
  whatsapp: string | null;
  enhancedSecurity: boolean;
}

export const newTopic = (): string => `op-${randomBytes(18).toString('base64url')}`;

type Row = { ntfy_topic: string; email: string | null; whatsapp: string | null; enhanced_security: boolean };
const map = (r: Row): Channels => ({ ntfyTopic: r.ntfy_topic, email: r.email, whatsapp: r.whatsapp, enhancedSecurity: r.enhanced_security });
const COLS = 'ntfy_topic, email, whatsapp, enhanced_security';

export async function getChannels(userId: number): Promise<Channels> {
  await pool.query('INSERT INTO notify_channels (user_id, ntfy_topic) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [userId, newTopic()]);
  const { rows } = await pool.query<Row>(`SELECT ${COLS} FROM notify_channels WHERE user_id = $1`, [userId]);
  return map(rows[0]!);
}

export async function rotateTopic(userId: number): Promise<Channels> {
  await getChannels(userId);
  const { rows } = await pool.query<Row>(`UPDATE notify_channels SET ntfy_topic = $2, rotated_at = now() WHERE user_id = $1 RETURNING ${COLS}`, [userId, newTopic()]);
  return map(rows[0]!);
}

// OP #787: the user picks their own ntfy topic. Anyone who knows it can read the pings, so it must be long enough to be a secret.
const TOPIC = /^[A-Za-z0-9_-]{12,64}$/;
export async function setTopic(userId: number, topic: string): Promise<Channels> {
  const t = topic.trim();
  if (!TOPIC.test(t)) throw new Error('A topic is 12 to 64 letters, digits, dashes or underscores. Make it hard to guess: anyone who knows it can read your notifications.');
  await getChannels(userId);
  const { rows } = await pool.query<Row>(`UPDATE notify_channels SET ntfy_topic = $2, rotated_at = now() WHERE user_id = $1 RETURNING ${COLS}`, [userId, t]);
  return map(rows[0]!);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+[1-9]\d{6,14}$/;

export async function setContacts(userId: number, patch: { email?: string | null; whatsapp?: string | null }): Promise<Channels> {
  const cur = await getChannels(userId);
  const clean = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const email = patch.email === undefined ? cur.email : clean(patch.email);
  const whatsapp = patch.whatsapp === undefined ? cur.whatsapp : clean(patch.whatsapp)?.replace(/[\s-]/g, '') ?? null;
  if (email && !EMAIL.test(email)) throw new Error("That email address doesn't look right.");
  if (whatsapp && !PHONE.test(whatsapp)) throw new Error('Use the WhatsApp number with country code, like +15551234567.');
  const { rows } = await pool.query<Row>(`UPDATE notify_channels SET email = $2, whatsapp = $3 WHERE user_id = $1 RETURNING ${COLS}`, [userId, email, whatsapp]);
  return map(rows[0]!);
}

export async function setEnhancedSecurityForUser(userId: number, on: boolean): Promise<Channels> {
  await getChannels(userId);
  const { rows } = await pool.query<Row>(`UPDATE notify_channels SET enhanced_security = $2 WHERE user_id = $1 RETURNING ${COLS}`, [userId, on]);
  return map(rows[0]!);
}

// The user's own toggle (multi mode). Single mode has no user row; the project toggle covers it.
export async function userEnhancedSecurity(userId?: number | null): Promise<boolean> {
  if (config.mode === 'single' || !userId) return false;
  return (await getChannels(userId)).enhancedSecurity;
}

// Where one user's pings go. Single mode: the instance's own settings.
export async function destinationFor(userId?: number | null): Promise<{ topic: string | undefined; email: string | undefined }> {
  if (config.mode === 'single' || !userId) return { topic: config.ntfyTopic, email: config.notifyEmail };
  const c = await getChannels(userId);
  return { topic: c.ntfyTopic, email: c.email ?? undefined};
}
