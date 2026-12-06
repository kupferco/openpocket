// Checks that scale with the change (OP #723, plan #710 part 4). One pure rule decides how much the pipeline checks a pull request:
//  - `skip`  nothing runs (only docs, notes or plans changed; the workflows already do this by file rule, this says the same),
//  - `light` typecheck, the tests of what changed and the build (the same run as an in-between round, `roundmode.ts`),
//  - `full`  everything.
// A change is small (light) when it touches at most `maxFiles` files and `maxLines` changed lines and none of them is shared
// config, a lockfile, types or the database (owner's answer Q7; both limits are project settings). Database and workflow tasks are
// never small. The level is written to the PR as one label `op-checks-<level>`; the pipelines read `op-checks-light` and keep their
// `check` gate name. Light never stands in for the full run on `main`: a push is never light (see deploy.yml), so what a light PR
// left out runs before production.
export type CheckLevel = 'skip' | 'light' | 'full';
export const CHECK_LEVELS: readonly CheckLevel[] = ['skip', 'light', 'full'];
export const CHECK_LABEL_PREFIX = 'op-checks-';
export const checkLabelFor = (level: CheckLevel): string => `${CHECK_LABEL_PREFIX}${level}`;
export const isCheckLabel = (l: string): boolean => (CHECK_LEVELS as readonly string[]).some((v) => l === checkLabelFor(v as CheckLevel));

export interface ChangedFile { path: string; add: number; del: number }

export interface CheckPlanInput {
  files: ChangedFile[];
  kind?: string | null;
  also?: string[];
  /** Project settings (`checks_small_files`, `checks_small_lines`, `checks_by_size`). */
  maxFiles: number;
  maxLines: number;
  enabled: boolean;
}
export interface CheckPlan { level: CheckLevel; reason: string }

const DOC = /\.(md|mdx)$|(^|\/)(docs?|notes?|plans?)\/.*\.txt$/i;
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/;
const CONFIG = /(^|\/)(package\.json|tsconfig[^/]*\.json|vite\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s|eslint\.config\.[cm]?js|\.eslintrc[^/]*|Dockerfile|\.env[^/]*|\.openpocket\/[^/]+|CLAUDE\.md)$|^\.github\/|^scripts\/|^templates\//;
const TYPES = /(^|\/)types?\.ts$|\.d\.ts$|(^|\/)types\/|(^|\/)shared\/|(^|\/)schema\.[a-z]+$/;
const DATABASE = /(^|\/)(migrations?|db|database|prisma|atlas|drizzle)\/|schema\.sql$|\.sql$/;

/** Why a path is "shared" (forces the full checks), or null. */
export function sharedReason(path: string): string | null {
  if (LOCKFILE.test(path)) return 'a lockfile changed';
  if (DATABASE.test(path)) return 'the database changed';
  if (CONFIG.test(path) && !DOC.test(path)) return 'shared config changed';
  if (TYPES.test(path)) return 'shared types changed';
  return null;
}

export function planChecks(i: CheckPlanInput): CheckPlan {
  const full = (reason: string): CheckPlan => ({ level: 'full', reason });
  if (i.files.length > 0 && i.files.every((f) => DOC.test(f.path))) return { level: 'skip', reason: 'Only docs changed.' };
  if (!i.enabled) return full('Light checks for small changes are off for this project.');
  if (i.files.length === 0) return full('No changed files known yet.');
  const heavy = [i.kind, ...(i.also ?? [])].find((k) => k === 'database' || k === 'workflow');
  if (heavy) return full(`A ${heavy} change always gets the full checks.`);
  for (const f of i.files) { const r = sharedReason(f.path); if (r) return full(`${r.charAt(0).toUpperCase()}${r.slice(1)} (${f.path}).`); }
  if (i.files.length > i.maxFiles) return full(`${i.files.length} files changed, more than ${i.maxFiles}.`);
  const lines = i.files.reduce((n, f) => n + f.add + f.del, 0);
  if (lines > i.maxLines) return full(`${lines} lines changed, more than ${i.maxLines}.`);
  return { level: 'light', reason: `Small change: ${i.files.length} file${i.files.length === 1 ? '' : 's'}, ${lines} lines.` };
}

/** Label changes to make so the PR carries exactly the planned level label (others of ours removed). Null when nothing to do. */
export function checkLabelChange(have: readonly string[] | null | undefined, level: CheckLevel): { add: string | null; remove: string[] } | null {
  const labels = have ?? [];
  const want = checkLabelFor(level);
  const add = labels.includes(want) ? null : want;
  const remove = labels.filter((l) => isCheckLabel(l) && l !== want);
  return add || remove.length ? { add, remove } : null;
}
