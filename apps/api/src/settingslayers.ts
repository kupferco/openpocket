// Layered settings (plan #434 Q21/Q22, on top of plan #366 S1): resolve(key, scope) over three layers, top to bottom
// org, project, task. The top layer is called "org", never "workspace". Pure: the repo reads the rows, this decides.
//
// A lower layer overrides the one above it. A layer can be locked: from then on the layers below may tighten the value
// (the stricter direction in `SettingDef.tighter`), never loosen it. A key with no stricter direction is simply fixed.
// A value that would loosen a lock is ignored, so the locked value stands and the answer says which layer decided.
import { getDef, defaultSettings, parseSetting, type SettingValue, type Settings } from './settings.js';

export const LAYERS = ['org', 'project', 'task'] as const;
export type Layer = (typeof LAYERS)[number];
/** Where an effective value came from: a layer, or the code default. */
export type Source = Layer | 'default';

export interface LayerEntry { value: SettingValue; locked?: boolean }
export type LayerValues = Partial<Record<Layer, Record<string, LayerEntry>>>;
export interface Resolved { value: SettingValue; layer: Source; locked: boolean }

// Is `next` at least as strict as `base` for this key?
export function isTighter(key: string, next: SettingValue, base: SettingValue): boolean {
  if (next === base) return true;
  const dir = getDef(key)?.tighter;
  if (!dir) return false;
  if (typeof next === 'boolean' || typeof base === 'boolean') return dir === 'lower' ? next === false : next === true;
  if (typeof next === 'string' || typeof base === 'string') return false; // choices have no order: a lock on one is absolute
  return dir === 'lower' ? next < base : next > base;
}

export function resolve(key: string, layers: LayerValues, log: (m: string) => void = (m) => console.warn(m)): Resolved {
  const def = getDef(key);
  if (!def) throw new Error(`Unknown setting: ${key}`);
  let out: Resolved = { value: def.default, layer: 'default', locked: false };
  let lock: SettingValue | undefined;
  for (const layer of LAYERS) {
    const e = layers[layer]?.[key];
    if (!e) continue;
    const v = parseSetting(key, e.value);
    if (v === undefined) { log(`setting ${key}: invalid value ${JSON.stringify(e.value)} in ${layer}, ignored`); continue; }
    if (lock !== undefined && !isTighter(key, v, lock)) continue; // would loosen a lock above
    out = { value: v, layer, locked: out.locked };
    if (e.locked) { lock = v; out.locked = true; }
  }
  return out;
}

/** Every key resolved; `layers` of where each value came from. */
export function resolveAll(layers: LayerValues, log?: (m: string) => void): { settings: Settings; layers: Record<string, Source> } {
  const settings = defaultSettings();
  const from: Record<string, Source> = {};
  for (const key of Object.keys(settings)) {
    const r = resolve(key, layers, log);
    settings[key] = r.value;
    from[key] = r.layer;
  }
  return { settings, layers: from };
}

/** Whether a layer may store this value now: refused when a layer above holds a lock it would loosen. */
export function canSet(key: string, layer: Layer, value: SettingValue, layers: LayerValues): { ok: true } | { ok: false; reason: string } {
  if (!getDef(key)) return { ok: false, reason: `Unknown setting: ${key}` };
  if (parseSetting(key, value) === undefined) return { ok: false, reason: `Invalid value for ${key}` };
  for (const above of LAYERS.slice(0, LAYERS.indexOf(layer))) {
    const e = layers[above]?.[key];
    if (e?.locked && !isTighter(key, value, e.value)) return { ok: false, reason: `Locked by the ${above}: it can only be tightened` };
  }
  return { ok: true };
}
