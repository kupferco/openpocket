// One number for people to see and say: the per-project task ref, `OP-625` (OP #665, plan #657).
// Pure rules shared by the API, the MCP tools and the web (no database here).
// A ref is always written with its code, never `#625`, so it cannot be mistaken for a PR number or the global id.
// The global `tasks.id` stays what machines read (URLs, workflow inputs, hooks, trailers, branches, folders).

export type TaskRefInput =
  | { kind: 'id'; id: number }
  | { kind: 'ref'; code: string; number: number };

// "OP-12", "op12", "op 12", "OP-012", "o p 12" (any case) into code and number; a bare number ("12", "#12") is the global id.
export function parseTaskRef(input: unknown): TaskRefInput | null {
  if (typeof input === 'number') return Number.isSafeInteger(input) && input > 0 ? { kind: 'id', id: input } : null;
  if (typeof input !== 'string') return null;
  const s = input.trim();
  const bare = /^#?(\d{1,15})$/.exec(s);
  if (bare) {
    const id = Number(bare[1]);
    return id > 0 ? { kind: 'id', id } : null;
  }
  // With a dash the code may hold digits (PFM2-3). Without one it is letters only, so "op12" is OP and 12.
  const m = /^([A-Za-z][A-Za-z0-9]{1,7})\s*-\s*(\d{1,15})$/.exec(s) ?? /^([A-Za-z](?:\s?[A-Za-z]){1,7})\s*(\d{1,15})$/.exec(s);
  if (!m) return null;
  const code = m[1]!.replace(/\s/g, '').toUpperCase();
  if (code.length < 2 || code.length > 8) return null;
  const number = Number(m[2]);
  return number > 0 ? { kind: 'ref', code, number } : null;
}

// "OP-12" from code and number.
export const formatRef = (code: string | null | undefined, number: number | string): string => `${code ?? 'PRJ'}-${number}`;

// What a person sees for a task: its ref, or `#id` only when no ref is known.
export const refText = (t: { ref?: string | null; id?: number; number?: number }): string => t.ref || 'a task';

// The MCP argument keys that hold a task id (a number as before, or a ref string like "OP-12").
export const TASK_ID_KEYS = ['task_id', 'fix_task_id', 'task_ids', 'chain', 'after', 'after_merged', 'goes_live_with'] as const;

// The ref when the object carries one (a full task does), else `#id`: for code that only sees a slim view of a task.
export const refOrId = (t: { id: number; ref?: string | null }): string => t.ref || idRef(t.id);

// Refs of tasks seen by this process, so messages that only hold a task id can still say the ref.
// Filled every time a task is read (repos/tasks.ts); a code rename clears it.
const seen = new Map<number, string>();
export const rememberRef = (id: number, ref: string): void => { seen.set(id, ref); };
export const forgetRefs = (): void => seen.clear();
/** The ref of a task known only by id (`OP-625`), or `#id` when it has not been read yet. */
export const idRef = (id: number): string => seen.get(id) ?? DELETED_TASK;

/** What a sentence says for a task that is unknown or gone. Never a number. */
export const DELETED_TASK = 'a deleted task';

/**
 * The one way to name a task in a sentence a person reads: its ref, with its short title when asked
 * (`OP-704 "Legacy features show their true stage"`), and "a deleted task" when it is unknown or gone.
 * Never the internal id: that stays in URLs, API fields, workflow inputs and the OpenPocket-Task trailer.
 */
export function refOf(t: { id?: number | null; ref?: string | null; title?: string | null } | null | undefined, opts: { title?: boolean } = {}): string {
  if (!t) return DELETED_TASK;
  const ref = t.ref || (t.id != null ? seen.get(t.id) : undefined);
  if (!ref) return t.id != null && !t.title ? DELETED_TASK : 'a task';
  return opts.title && t.title ? `${ref} "${t.title}"` : ref;
}

/** Like `refOf` for a task known only by id (and maybe a title read elsewhere). */
export const taskLabel = (id: number | null | undefined, title?: string | null): string =>
  id == null ? DELETED_TASK : refOf({ id, ref: seen.get(id), title }, { title: !!title });

/**
 * Text stored before refs were used ("Conflicts with #196 (merged)", "Touches files that task 7 is also changing", "Waits for #12 ...")
 * shown with the refs of the tasks it names, where those are known. Display only: nothing stored is changed.
 */
export function showRefs(text: string | null | undefined): string | null {
  if (!text) return text ?? null;
  const one = (n: string): string => seen.get(Number(n)) ?? DELETED_TASK_PENDING + n;
  const out = text
    .replace(/\b(Conflicts with|Waits for|Waiting for) #(\d+)/g, (_m, lead, n) => `${lead} ${one(n)}`)
    .replace(/\bthat tasks? ((?:\d+, )*\d+(?: and \d+)?) (is|are)\b/g, (_m, list: string, v: string) => `that ${list.replace(/\d+/g, (n) => one(n))} ${v}`)
    .replace(/#(\d+)(?= \()/g, (_m, n) => one(n));
  return out.replace(new RegExp(DELETED_TASK_PENDING + '(\\d+)', 'g'), (_m, n) => `#${n}`);
}
const DELETED_TASK_PENDING = '\u0000';

/** "There's no task OP-12." when the ref is known, else "That task was deleted." */
export const missingTask = (id: number): string => (seen.has(id) ? `There's no task ${seen.get(id)}.` : 'That task was deleted.');

/** The value of `?task=` in a link for a task known only by id: its ref when it has been read, else the id (the address is rewritten once opened). */
export const idParam = (id: number): string => { const r = seen.get(id); return r ? encodeURIComponent(r) : String(id); };

// Resolving what a person typed or said to a task id. The lookups are the caller's, already limited to what the caller may see.
export interface RefCandidate { id: number; ref: string }
export interface RefLookup {
  byRef: (code: string, number: number) => Promise<RefCandidate[]>;
  byNumber: (number: number) => Promise<RefCandidate[]>; // tasks whose per-project number is this
  byId: (id: number) => Promise<RefCandidate | null>;
}
export type RefResolution = { ok: true; id: number } | { ok: false; message: string };

// A JSON number is the global id (machine use, never guessed). A string is a ref ("OP-12", "op 12"); a bare number in a string ("12", "#12")
// means the global id, unless a task in another project also has that per-project number: then it asks which, naming the matches.
export async function resolveTaskArg(input: unknown, lookup: RefLookup): Promise<RefResolution> {
  const parsed = parseTaskRef(input);
  if (!parsed) return { ok: false, message: `"${String(input)}" is not a task. Say a ref like OP-12.` };
  if (parsed.kind === 'ref') {
    const found = await lookup.byRef(parsed.code, parsed.number);
    if (found.length === 1) return { ok: true, id: found[0]!.id };
    if (found.length > 1) return { ok: false, message: `${formatRef(parsed.code, parsed.number)} matches ${found.map((f) => f.ref).join(' and ')}. Which one?` };
    return { ok: false, message: `There's no task ${formatRef(parsed.code, parsed.number)}.` };
  }
  if (typeof input === 'number') return { ok: true, id: parsed.id };
  const [global, others] = await Promise.all([lookup.byId(parsed.id), lookup.byNumber(parsed.id)]);
  const all = new Map<number, RefCandidate>();
  if (global) all.set(global.id, global);
  for (const o of others) all.set(o.id, o);
  if (all.size > 1) return { ok: false, message: `${parsed.id} could be ${[...all.values()].map((c) => c.ref).join(' or ')}. Say the code, like ${[...all.values()][0]!.ref}.` };
  return { ok: true, id: parsed.id };
}

// The MCP arguments with every task id written as a ref or a string turned into the global id. Anything else is left as it is.
export async function resolveTaskArgs(args: unknown, lookup: RefLookup): Promise<{ ok: true; args: unknown } | { ok: false; message: string }> {
  const bad: string[] = [];
  const one = async (v: unknown): Promise<unknown> => {
    if (typeof v === 'number' || v === null || v === undefined) return v;
    const r = await resolveTaskArg(v, lookup);
    if (!r.ok) { bad.push(r.message); return v; }
    return r.id;
  };
  const walk = async (v: unknown, key: string | null): Promise<unknown> => {
    if (Array.isArray(v)) return Promise.all(v.map((x) => (key && (TASK_ID_KEYS as readonly string[]).includes(key) ? one(x) : walk(x, null))));
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[k] = await walk(x, k);
      return o;
    }
    return key && (TASK_ID_KEYS as readonly string[]).includes(key) ? one(v) : v;
  };
  const out = await walk(args, null);
  return bad.length ? { ok: false, message: bad[0]! } : { ok: true, args: out };
}

// The task code field (project settings, Create project, first run): what is typed, the problem with it, and the live preview.
export const TASK_CODE_HELP = '2 to 8 letters or digits, starting with a letter. 2 to 4 letters is easiest to say aloud.';
export const cleanCodeInput = (raw: string): string => raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
export function taskCodeProblem(raw: string): string | null {
  const c = raw.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{1,7}$/.test(c)) return 'A task code is 2 to 8 letters or digits and starts with a letter, like OP.';
  return null;
}
/** "OP-1, OP-2, ..." for the live preview. */
export const codePreview = (raw: string, from = 1): string => {
  const c = raw.trim().toUpperCase() || 'CODE';
  return `${c}-${from}, ${c}-${from + 1}...`;
};
