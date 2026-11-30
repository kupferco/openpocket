// Before / after pairing for screenshots. Names follow
// `<page>-<state>-<viewport>-<theme>[-before].png` (plan #252). The capture of `main`
// is the "before"; the task branch's capture is the "after". Pairs match by name.
// Images live in a bucket, not in git, so these are plain names, not paths.

export interface ShotRef { name: string; url: string }
export interface ShotPair { key: string; name: string; before: ShotRef | null; after: ShotRef | null; kind: 'changed' | 'new' | 'removed' }

const BEFORE = /-before\.png$/i;
const EXT = /\.png$/i;

export const isBefore = (name: string): boolean => BEFORE.test(name);

// `home-expanded-phone-dark-before.png` and `home-expanded-phone-dark.png` share the key.
export const pairKey = (name: string): string => name.replace(BEFORE, '').replace(EXT, '').toLowerCase();

// A page that did not exist on main has no before shot: it shows "New", never a blank half.
export function pairShots(shots: ShotRef[]): ShotPair[] {
  const by = new Map<string, ShotPair>();
  for (const s of shots) {
    const key = pairKey(s.name);
    const p = by.get(key) ?? { key, name: key, before: null, after: null, kind: 'new' as const };
    if (isBefore(s.name)) p.before = s; else p.after = s;
    by.set(key, p);
  }
  const out = [...by.values()];
  for (const p of out) p.kind = p.before && p.after ? 'changed' : p.after ? 'new' : 'removed';
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

// Which image the toggle shows. Falls back to the one that exists.
export function shown(p: ShotPair, side: 'before' | 'after'): ShotRef | null {
  return (side === 'before' ? p.before ?? p.after : p.after ?? p.before) ?? null;
}

export const label = (p: ShotPair): string =>
  p.kind === 'new' ? 'New' : p.kind === 'removed' ? 'Removed' : 'Before / After';
