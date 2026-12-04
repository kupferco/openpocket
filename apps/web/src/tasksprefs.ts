// The Tasks screen remembers its last view, scope and stage filter per user, in this browser (OP #560).
export type Mode = 'board' | 'list';
export type Prefs<S extends string, V extends string> = { mode: Mode; scope: S; stage: V | 'all' };

export const prefsKey = (user: string | null | undefined) => `openpocket_tasks_view:${user || 'me'}`;

/** Reads what was saved; anything missing or no longer valid falls back to List / first scope / all stages. */
export function readPrefs<S extends string, V extends string>(raw: string | null, scopes: readonly S[], stages: readonly V[]): Prefs<S, V> {
  const out: Prefs<S, V> = { mode: 'list', scope: scopes[0]!, stage: 'all' };
  try {
    const p = raw ? JSON.parse(raw) as Partial<Prefs<S, V>> : {};
    if (p.mode === 'board' || p.mode === 'list') out.mode = p.mode;
    if (p.scope && scopes.includes(p.scope)) out.scope = p.scope;
    // Saved before Live became a stage chip: the old Live tab is Active with the Live chip.
    else if ((p.scope as string) === 'live' && (stages as readonly string[]).includes('live')) { out.scope = scopes[0]!; out.stage = 'live' as V; return out; }
    if (p.stage && (p.stage === 'all' || stages.includes(p.stage as V))) out.stage = p.stage;
  } catch { /* corrupt value: defaults */ }
  return out;
}

export const projectKey = (user: string | null | undefined) => `openpocket_tasks_project:${user || 'me'}`;

/** The saved project filter, only if that project still exists; otherwise 0 (all projects). */
export function readProject(raw: string | null, ids: readonly number[]): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && ids.includes(n) ? n : 0;
}

/** The one mobile rule: on a phone there is no List/Board switch and no Board view, whatever was saved or asked for. */
export const boardAllowed = (phone: boolean, active: boolean, liveChip: boolean, mode: Mode): boolean => !phone && active && !liveChip && mode === 'board';
