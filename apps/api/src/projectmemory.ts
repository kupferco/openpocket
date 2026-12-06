// Project memory in the repo (OP #722, part 3 of plan #710). A short curated document, `.openpocket/memory.md`, on the project's
// default branch. Every session reads it first; it seeds fresh feature sessions. It is changed only by a memory refresh task,
// through a normal pull request, and that task may write nothing else (the same kind of guard as a diagnosis). The file is the
// truth; nothing here is stored in the database. Pure rules only: paths, size, age, when a refresh is due, the refresh brief.
// The GitHub reads and the task creation are in projectmemorywire.ts.

import { mentionsLegacyName } from './legacy.js';

export const MEMORY_FILE = '.openpocket/memory.md';
export const MEMORY_DIR = '.openpocket/memory/';
/** The line the workflow reads from the brief to know a run is a memory refresh (a forged line only makes a run stricter). */
export const MEMORY_MARKER = 'OpenPocket-Task-Type: memory';
/** The line a coding session adds to its final answer when the memory was wrong or missing something. */
export const MEMORY_NOTE_PREFIX = 'OpenPocket-Memory:';

/** Size budget: memory.md about 4,000 tokens, the whole folder 20,000. A refresh over it must delete something. */
export const MEMORY_TOKEN_BUDGET = 4000;
export const MEMORY_FOLDER_TOKEN_BUDGET = 20000;
/** At most one refresh per project per day, and one at a time. */
export const REFRESH_MIN_HOURS = 24;
/** Staleness over this share of the items that name a source file asks for a refresh. */
export const STALE_SHARE = 0.2;
/** A change to one of these always asks for a refresh. */
export const ALWAYS_REFRESH_PATHS = ['package.json', 'CLAUDE.md', '.openpocket/project.json'];

const normalise = (p: string): string => p.trim().replace(/^\.\//, '').replace(/\\/g, '/');

/** True for the one file and the folder beside it a memory refresh may write. No `..`, no absolute paths. */
export function memoryPathAllowed(path: string): boolean {
  const p = normalise(path);
  if (!p || p.startsWith('/') || p.split('/').some((s) => s === '..' || s === '.' || s === '')) return false;
  return p === MEMORY_FILE || (p.startsWith(MEMORY_DIR) && p.length > MEMORY_DIR.length);
}

/** The files a memory refresh changed that it may not have. Empty = fine. The workflow step applies the same rule. */
export const memoryPaths = (changed: string[]): string[] => changed.map(normalise).filter((p) => p && !memoryPathAllowed(p));

/** The one sentence the failed check says. */
export function memoryViolation(changed: string[]): string | null {
  const bad = memoryPaths(changed);
  if (!bad.length) return null;
  const shown = bad.slice(0, 10).join(', ') + (bad.length > 10 ? `, and ${bad.length - 10} more` : '');
  return `Memory task changed app files: ${shown}. A memory refresh may only write ${MEMORY_FILE} and ${MEMORY_DIR}, so nothing was pushed.`;
}

/** The memory files whose text carries the old product name. A refresh must not write it; the workflow step and tests use the same rule. */
export const memoryLegacyNames = (files: Array<{ path: string; text: string }>): string[] => files.filter((f) => mentionsLegacyName(f.text)).map((f) => f.path);

/** A rough token count (four characters a token): enough for a budget, no tokenizer needed. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export interface MemoryInfo {
  exists: boolean;
  bytes: number;
  tokens: number;
  overBudget: boolean;
  /** Days since the file last changed on the default branch; null when unknown or missing. */
  ageDays: number | null;
  /** Repo paths the memory names as `source:`, the ones a change can make stale. */
  sources: string[];
}

/** Items that point at a file carry `source: <path>` (or `(source: <path>)`); those are the paths a main change can outdate. */
export function memorySources(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/source:\s*`?([A-Za-z0-9_@.\/-]+)`?/g)) {
    const p = normalise(m[1]!.replace(/[.,;]+$/, ''));
    if (p && !p.startsWith('/') && !p.includes('..')) out.add(p);
  }
  return [...out];
}

export function memoryInfo(text: string | null, lastChangedAt: string | null, now: Date = new Date()): MemoryInfo {
  if (text === null) return { exists: false, bytes: 0, tokens: 0, overBudget: false, ageDays: null, sources: [] };
  const tokens = estimateTokens(text);
  const t = lastChangedAt ? Date.parse(lastChangedAt) : NaN;
  return {
    exists: true, bytes: Buffer.byteLength(text, 'utf8'), tokens, overBudget: tokens > MEMORY_TOKEN_BUDGET,
    ageDays: Number.isFinite(t) ? Math.max(0, Math.floor((now.getTime() - t) / 86_400_000)) : null,
    sources: memorySources(text),
  };
}

const touches = (changed: string, source: string): boolean => changed === source || (source.endsWith('/') && changed.startsWith(source)) || changed.startsWith(`${source}/`);

export interface RefreshInput {
  /** Paths changed on the default branch (the merged pull request's files). */
  changed: string[];
  info: MemoryInfo;
  /** A memory refresh task is already open for the project. */
  open: boolean;
  /** When the last refresh task was made (any state); null if never. */
  lastRefreshAt: string | null;
  now?: Date;
}

export interface RefreshDecision { due: boolean; reason: string }

/**
 * Whether main moving asks for a memory refresh. Never for a change that only touched the memory itself, never while one is
 * open, never twice in a day. Otherwise: no memory yet, a change to package.json, CLAUDE.md or the project file, or 20 percent
 * of the memory's named source files changed.
 */
export function refreshDue(i: RefreshInput): RefreshDecision {
  const now = i.now ?? new Date();
  const changed = i.changed.map(normalise).filter(Boolean);
  const outside = changed.filter((p) => !memoryPathAllowed(p));
  if (!outside.length) return { due: false, reason: 'only the memory changed' };
  if (i.open) return { due: false, reason: 'a memory refresh is already open' };
  const last = i.lastRefreshAt ? Date.parse(i.lastRefreshAt) : NaN;
  if (Number.isFinite(last) && now.getTime() - last < REFRESH_MIN_HOURS * 3_600_000) return { due: false, reason: 'a refresh was made in the last day' };
  if (!i.info.exists) return { due: true, reason: 'the project has no memory yet' };
  const key = outside.find((p) => ALWAYS_REFRESH_PATHS.includes(p));
  if (key) return { due: true, reason: `${key} changed` };
  const stale = i.info.sources.filter((s) => outside.some((c) => touches(c, s)));
  if (i.info.sources.length && stale.length / i.info.sources.length >= STALE_SHARE) return { due: true, reason: `${stale.length} of ${i.info.sources.length} remembered files changed` };
  return { due: false, reason: 'the memory still matches main' };
}

/** `OpenPocket-Memory:` lines from final answers: what sessions found wrong or missing, one line each, no duplicates, capped. */
export function memoryNotes(answers: (string | null | undefined)[], limit = 20): string[] {
  const seen = new Set<string>();
  for (const a of answers) {
    for (const line of String(a ?? '').split('\n')) {
      const m = /^\s*OpenPocket-Memory:\s*(.+?)\s*$/.exec(line);
      if (m) seen.add(m[1]!.slice(0, 300));
    }
  }
  return [...seen].slice(0, limit);
}

/** What the refresh session is told, added to the brief. */
export function memoryRules(reason: string, notes: string[]): string {
  return [
    '',
    '---',
    MEMORY_MARKER,
    'This is a MEMORY REFRESH task. Update the project memory so a session that reads it first needs less exploring. Change no app code.',
    `- The only files you may write are \`${MEMORY_FILE}\` and files in \`${MEMORY_DIR}\`. Anything else fails the run and nothing is pushed.`,
    `- Why now: ${reason}.`,
    `- Keep \`${MEMORY_FILE}\` under about ${MEMORY_TOKEN_BUDGET.toLocaleString('en-US')} tokens and the whole folder under ${MEMORY_FOLDER_TOKEN_BUDGET.toLocaleString('en-US')}. When it would go over, delete something: an old fact has to earn its place.`,
    '- Keep: an architecture map (top-level folders, entry points, where the business rules live, how to run the checks, the stack), a short glossary, gotchas (one line each with the task reference), and a file index (path and one-line purpose). Point to CLAUDE.md for rules, never copy them.',
    '- Mark every item that points at a file with `source: <repo path>`, so a later change to that file marks the item stale.',
    '- Never write the product\'s old name (before the rename). Say OpenPocket; where the old names still work, point to `apps/api/src/legacy.ts` without spelling them.',
    '- Drop anything stale or no longer true on the default branch. Never include secrets, tokens, personal or customer data, an earlier task\'s conversation, its brief, error output, or anything about a branch that is not merged.',
    ...(notes.length ? ['- Sessions reported these corrections; check each against the code and keep only what is true:', ...notes.map((n) => `  - ${n}`)] : []),
    'It has no preview; when merged, nothing deploys.',
  ].join('\n');
}

export const memoryTitle = 'Refresh project memory';

/** The lines every coding session is told about the memory (the GitHub prompt and the agent's prompt carry the same words). */
export const MEMORY_PROMPT_LINES = [
  `Read ${MEMORY_FILE} first if it exists: it is the project's curated map. Do not edit it in this task.`,
  `If something in it was wrong or missing for what you just did, add one line "${MEMORY_NOTE_PREFIX} <what is wrong>" to your final answer; a refresh task collects them.`,
];
