// Where the board is and how its lists are filtered survives a refresh (OP #736).
// The address hash is the truth (`#t.scope=archive&f.q=login`); the last values are also kept per browser in localStorage.
// URL wins over storage, storage wins over defaults. Anything missing, invalid or unreadable falls back to the default.
import { useCallback, useState } from 'react';

export type Params = Record<string, string>;
/** What a key may hold: a fixed list of values, or `'text'` for free text. */
export type Allowed = readonly string[] | 'text';
export type Spec<K extends string> = Record<K, Allowed>;

export const MAX_TEXT = 200;

/** `#a=1&b=x%20y` to `{ a: '1', b: 'x y' }`. A leading `#` or `#/` is allowed. */
export function parseHash(hash: string): Params {
  const out: Params = {};
  const body = hash.replace(/^#\/?/, '');
  if (!body) return out;
  try {
    for (const [k, v] of new URLSearchParams(body)) out[k] = v;
  } catch { /* unreadable: nothing */ }
  return out;
}

/** The reverse. Empty values are left out; keys are sorted so the address is stable. */
export function buildHash(p: Params): string {
  const q = new URLSearchParams();
  for (const k of Object.keys(p).sort()) if (p[k]) q.set(k, p[k]!);
  const s = q.toString();
  return s ? `#${s}` : '';
}

/** Changes some keys of a hash and keeps the rest. A value of `''` removes the key. */
export function mergeHash(hash: string, patch: Params): string {
  return buildHash({ ...parseHash(hash), ...patch });
}

function valid(v: unknown, allowed: Allowed): v is string {
  if (typeof v !== 'string') return false;
  return allowed === 'text' ? v.length <= MAX_TEXT : allowed.includes(v);
}

/** Reads the keys of the spec. A URL that names any `ns.` key is the whole truth for that list (a missing key means the default); with none, the stored values, then the defaults. */
export function resolve<K extends string>(ns: string, spec: Spec<K>, defaults: Record<K, string>, urlParams: Params, stored: Params): Record<K, string> {
  const keys = Object.keys(spec) as K[];
  const fromUrl = keys.some((k) => `${ns}.${k}` in urlParams);
  const out = { ...defaults };
  for (const k of keys) {
    const v = fromUrl ? urlParams[`${ns}.${k}`] : stored[k];
    if (valid(v, spec[k])) out[k] = v;
  }
  return out;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const browserStore = (): Store | null => { try { return localStorage; } catch { return null; } };

/** The stored values, `{}` when nothing is there, storage throws or the value is not a plain object of strings. */
export function loadStored(key: string, store: Store | null = browserStore()): Params {
  try {
    const raw = store?.getItem(key);
    if (!raw) return {};
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Params = {};
    for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
    return out;
  } catch { return {}; }
}

/** Best effort: private mode or a full disk must not break the page. */
export function saveStored(key: string, p: Params, store: Store | null = browserStore()): boolean {
  try { store?.setItem(key, JSON.stringify(p)); return !!store; } catch { return false; }
}

/** Puts `patch` into the address hash (with `ns.` in front of each key). `push` adds a history entry, otherwise the entry is replaced. */
export function writeHash(patch: Params, push = false): void {
  try {
    const next = mergeHash(location.hash, patch);
    if (next === (location.hash === '#' ? '' : location.hash)) return;
    const url = `${location.pathname}${location.search}${next}`;
    if (push) history.pushState(history.state, '', url); else history.replaceState(history.state, '', url);
  } catch { /* no history API: the filters just aren't in the address */ }
}

const prefixed = (ns: string, p: Params): Params => Object.fromEntries(Object.entries(p).map(([k, v]) => [`${ns}.${k}`, v]));

/**
 * The one helper every list uses: `const [f, set] = useViewParams('f', spec, defaults, 'openpocket_list:features')`.
 * `set` takes some keys; each change is saved in this browser and written to the address (replace, no new history entry).
 */
export function useViewParams<K extends string>(ns: string, spec: Spec<K>, defaults: Record<K, string>, storageKey: string): [Record<K, string>, (patch: Partial<Record<K, string>>) => void] {
  const [value, setValue] = useState(() => {
    const v = resolve(ns, spec, defaults, parseHash(location.hash), loadStored(storageKey));
    writeHash(prefixed(ns, differs(v, defaults)));
    return v;
  });
  const set = useCallback((patch: Partial<Record<K, string>>) => {
    setValue((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(patch) as K[]) if (valid(patch[k], spec[k])) next[k] = patch[k]!;
      saveStored(storageKey, next);
      writeHash(prefixed(ns, differs(next, defaults)));
      return next;
    });
  }, [ns, storageKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return [value, set];
}

/** Only values that are not the default go in the address; a default that was dropped is written as '' so a stale key is removed. */
function differs<K extends string>(v: Record<K, string>, defaults: Record<K, string>): Params {
  const out: Params = {};
  for (const k of Object.keys(v) as K[]) out[k] = v[k] === defaults[k] ? '' : v[k];
  return out;
}
