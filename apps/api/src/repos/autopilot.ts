import { pool } from '../db.js';
import { normalizeAutopilot, type AutopilotSettings } from '../autopilot.js';

export interface AutopilotTemplate { id: number; name: string; settings: AutopilotSettings; createdAt: string }

interface Row { id: string; name: string; settings: unknown; created_at: Date }
const map = (r: Row): AutopilotTemplate => ({ id: Number(r.id), name: r.name, settings: normalizeAutopilot(r.settings), createdAt: r.created_at.toISOString() });

export async function listTemplates(): Promise<AutopilotTemplate[]> {
  const { rows } = await pool.query<Row>('SELECT id, name, settings, created_at FROM autopilot_templates ORDER BY name');
  return rows.map(map);
}

export async function getTemplate(id: number): Promise<AutopilotTemplate | null> {
  const { rows } = await pool.query<Row>('SELECT id, name, settings, created_at FROM autopilot_templates WHERE id = $1', [id]);
  return rows[0] ? map(rows[0]) : null;
}

export async function findTemplate(nameOrId: string): Promise<AutopilotTemplate | null> {
  const t = nameOrId.trim();
  if (/^\d+$/.test(t)) return getTemplate(Number(t));
  const { rows } = await pool.query<Row>('SELECT id, name, settings, created_at FROM autopilot_templates WHERE lower(name) = lower($1)', [t]);
  return rows[0] ? map(rows[0]) : null;
}

// Creates the template, or replaces the settings of the one with that name.
export async function saveTemplate(name: string, settings: AutopilotSettings): Promise<AutopilotTemplate> {
  const { rows } = await pool.query<Row>(
    `INSERT INTO autopilot_templates (name, settings) VALUES ($1, $2::jsonb)
     ON CONFLICT (user_id, name) DO UPDATE SET settings = EXCLUDED.settings
     RETURNING id, name, settings, created_at`,
    [name.trim(), JSON.stringify(settings)],
  );
  return map(rows[0]!);
}

export async function removeTemplate(id: number): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM autopilot_templates WHERE id = $1', [id]);
  return (rowCount ?? 0) > 0;
}
