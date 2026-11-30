import { pool } from './db.js';

// Which events send a phone push. Needs action and Ready for you always do; the rest are settings with quiet defaults.
// Strict ("Show autopilot steps" in the UI): the automatic steps the feed records are pushed too.
export const OPTIONAL_CLASSES = ['live', 'risky_kind', 'draft_deleted'] as const;
export type OptionalClass = (typeof OPTIONAL_CLASSES)[number];
export type NotifyPrefs = Record<OptionalClass, boolean> & { strict: boolean };

export const DEFAULT_PREFS: NotifyPrefs = { live: true, risky_kind: true, draft_deleted: true, strict: false };

export function normalizePrefs(raw: unknown): NotifyPrefs {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_PREFS };
  for (const k of [...OPTIONAL_CLASSES, 'strict'] as const) if (typeof o[k] === 'boolean') out[k] = o[k] as boolean;
  return out;
}

// Should this event push? `cls` is the setting that governs it (none: always on, as asked by the caller).
// `quiet` marks events that never push in the default mode (automatic results, plan merges): only Strict sends them.
export function shouldPush(wanted: boolean, p: NotifyPrefs, cls?: OptionalClass, quiet = false): boolean {
  if (p.strict) return true;
  if (!wanted) return false;
  if (quiet) return false;
  return cls ? p[cls] : true;
}

const KEY = 'notification_prefs';

export async function getPrefs(): Promise<NotifyPrefs> {
  try {
    const r = await pool.query(`SELECT value FROM instance_settings WHERE key = $1`, [KEY]);
    return normalizePrefs(r.rows[0]?.value);
  } catch (err) {
    console.error('notification settings failed', err);
    return { ...DEFAULT_PREFS };
  }
}

export async function setPrefs(patch: unknown): Promise<NotifyPrefs> {
  const next = { ...(await getPrefs()), ...normalizePrefsPatch(patch) };
  await pool.query(
    `INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [KEY, JSON.stringify(next)],
  );
  return next;
}

function normalizePrefsPatch(raw: unknown): Partial<NotifyPrefs> {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Partial<NotifyPrefs> = {};
  for (const k of [...OPTIONAL_CLASSES, 'strict'] as const) if (typeof o[k] === 'boolean') out[k] = o[k] as boolean;
  return out;
}
