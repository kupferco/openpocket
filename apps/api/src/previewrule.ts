// The central rule for previews (plan #392, rules table from #366/#391): a preview is built
// only when there is something to look at. Pure, shared by status, the board, the workflow
// templates (their path filter is VISUAL_GLOBS) and the savings report.
import type { Kind } from './kind.js';
import { isDatabaseFile } from './changetype.js';

// Web app / UI / site / CAD files. Everything else (API, database, tests, docs, plans, pipeline)
// has nothing to see.
const TEST = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(__tests__|tests?|e2e)\//i;
const VISUAL = /(^|\/)apps\/web\/|(\.(tsx|jsx|vue|svelte|css|scss|sass|less|html?|svg|png|jpe?g|gif|webp|ico|woff2?|glb|gltf|stl|step|stp)$)|(^|\/)(components?|pages?|views?|screens?|styles?|public|site|www|renders?|models?|cad)\//i;
const NOT_VISUAL_DIR = /(^|\/)(docs?|notes?|plans?)\//i;

export const isVisualFile = (f: string): boolean => {
  if (TEST.test(f) || /\.md(x)?$/i.test(f)) return false;
  if (/(^|\/)renders?\/.*\.png$/i.test(f)) return true;
  if (NOT_VISUAL_DIR.test(f)) return false;
  // OP #628: logic and config under apps/web (live.ts, tasks.ts, vite config) have nothing to look at; the workflow's `visual` step agrees.
  if (/(^|\/)apps\/web\/.*\.(m?[jt]s|json)$/i.test(f)) return false;
  return VISUAL.test(f);
};

// Path globs for a workflow's `paths:` filter, kept in step with the regexes above.
export const VISUAL_GLOBS = ['apps/web/**', '**/*.{tsx,jsx,vue,svelte,css,scss,html,svg,png,jpg,jpeg,gif,webp,ico,glb,gltf,stl,step}', '**/{components,pages,views,screens,styles,public,site,renders,models,cad}/**'];

// Files that cannot change what runs: markdown anywhere, and text in docs/notes/plans folders. A PR whose
// files are all of these (a plan's answer commits) starts no checks, preview or visual work: the workflow's
// `changes` job uses the same list (kept in step by previewrule.test.ts). Anything else, an empty or unreadable
// list included, is code: fail closed.
const DOC_ONLY = /(\.mdx?$)|((^|\/)(docs?|notes?|plans?)\/.*\.(txt|mdx?)$)/i;
export const isDocOnlyFile = (f: string): boolean => DOC_ONLY.test(f);
export const changesOnlyDocs = (files: string[] | null | undefined): boolean => !!files && files.length > 0 && files.every(isDocOnlyFile);
// The same decision as a shell `case` pattern, written into the workflows.
export const DOC_ONLY_CASE = '*.md|*.mdx|docs/*.txt|*/docs/*.txt|doc/*.txt|*/doc/*.txt|notes/*.txt|*/notes/*.txt|note/*.txt|*/note/*.txt|plans/*.txt|*/plans/*.txt|plan/*.txt|*/plan/*.txt';

export interface PreviewRuleInput {
  files: string[] | null;
  // The task's kind: 'preview' means the owner or detection says it is visual.
  kind?: Kind | null;
  taskType?: 'change' | 'planning' | 'diagnosis';
  chosenKind?: boolean;
  // The owner's switch on the task (OP #534): true / false wins over the guess; null/undefined = guess.
  choice?: boolean | null;
}

// The automatic guess. null = not known yet (no files read): behave as before.
// A kind the owner chose that has nothing to look at (review, workflow) never builds a preview (OP #534 rule 2).
export function guessPreview(i: Omit<PreviewRuleInput, 'choice'>): boolean | null {
  if (i.taskType === 'planning' || i.taskType === 'diagnosis' || i.kind === 'planning') return false;
  if (i.chosenKind && (i.kind === 'preview' || i.kind === 'design')) return true;
  if (i.chosenKind && (i.kind === 'review' || i.kind === 'workflow')) return false;
  if (!i.files) return null;
  // The preview's test database can't run a schema change: nothing useful to open.
  if (i.files.some(isDatabaseFile)) return false;
  return i.files.some(isVisualFile);
}

export type PreviewOffReason = 'nothing_visual' | 'database';
export const PREVIEW_OFF_TEXT: Record<PreviewOffReason, string> = {
  nothing_visual: 'No preview: nothing visual changed',
  database: "No preview: the preview database can't run this change",
};

// Why the automatic rule switches the preview off; null when it is on or not known. Re-run after every round,
// so a later round that adds visual files turns it on again. The owner's switch is separate (choice).
export function previewOffReason(i: Omit<PreviewRuleInput, 'choice'>): PreviewOffReason | null {
  if (guessPreview(i) !== false) return null;
  if (i.files && i.files.some(isDatabaseFile) && i.taskType !== 'planning' && i.taskType !== 'diagnosis') return 'database';
  return 'nothing_visual';
}

// Is this a preview task? The owner's switch first, then the guess. Planning never has a preview.
export function needsPreview(i: PreviewRuleInput): boolean | null {
  if (i.taskType === 'planning' || i.taskType === 'diagnosis' || i.kind === 'planning') return false;
  if (i.choice === true || i.choice === false) return i.choice;
  return guessPreview(i);
}

// The pipeline follows the task's preview setting through one PR label (deploy.yml, templates/deploy-cloudrun.yml):
// `op-preview` builds the preview on every round that changes code, `op-no-preview` never builds one. No label (old
// tasks, an API error) falls back to the pipeline's own file rule, as before.
export const PREVIEW_ON_LABEL = 'op-preview';
export const PREVIEW_OFF_LABEL = 'op-no-preview';
export const previewLabelFor = (needs: boolean | null): string | null => (needs === true ? PREVIEW_ON_LABEL : needs === false ? PREVIEW_OFF_LABEL : null);

// The label to add and the one to remove so the PR says `want`; null when the PR already says it.
export function labelChange(have: string | null, want: string | null): { add: string | null; remove: string | null } | null {
  if (want === have || want === null) return null;
  return { add: want, remove: want === PREVIEW_ON_LABEL ? PREVIEW_OFF_LABEL : PREVIEW_ON_LABEL };
}

// OP #534 rule 5: a preview task is never Ready on an older build. True when the preview shown was built from
// another commit than the PR's head. Unknown commits (old tasks, a report without a sha) are not called stale.
// Firebase and CAD previews are not reported per commit, so they are left out.
export function previewStale(t: { needsPreview?: boolean | null; previewUrl?: string | null; previewSha?: string | null; headSha?: string | null; previewKind?: string | null }): boolean {
  if (t.needsPreview === false || !t.previewUrl || !t.previewSha || !t.headSha) return false;
  if (t.previewKind === 'firebase' || t.previewKind === 'cad') return false;
  return t.previewSha !== t.headSha;
}

// Plain words for the card: what the guess says, and whether the owner overrode it.
export function previewSettingText(choice: boolean | null, guess: boolean | null): string {
  const g = guess === true ? 'preview' : guess === false ? 'no preview' : 'not known yet';
  if (choice === true || choice === false) return `${choice ? 'Preview on' : 'Preview off'} (your choice; the guess was ${g})`;
  return guess === null ? 'Preview: guessed when the files are known' : `${guess ? 'Preview on' : 'Preview off'} (guessed)`;
}

export interface SavingsTask { id: number; at: string; files: string[]; previewMinutes?: number | null }
export interface Savings { weeks: { week: string; tasks: number; skipped: number; minutes: number }[]; avgPerWeek: { runs: number; minutes: number } }

// Preview runs and Actions minutes the rule would have saved, per ISO week from history.
// `fallbackMinutes` is used when a task has no measured preview time (a typical preview job).
export function previewSavings(tasks: SavingsTask[], fallbackMinutes = 6): Savings {
  const by = new Map<string, { tasks: number; skipped: number; minutes: number }>();
  for (const t of tasks) {
    const d = new Date(t.at);
    const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
    const key = mon.toISOString().slice(0, 10);
    const w = by.get(key) ?? { tasks: 0, skipped: 0, minutes: 0 };
    w.tasks++;
    if (needsPreview({ files: t.files }) === false) { w.skipped++; w.minutes += t.previewMinutes ?? fallbackMinutes; }
    by.set(key, w);
  }
  const weeks = [...by].sort(([a], [b]) => a.localeCompare(b)).map(([week, v]) => ({ week, ...v }));
  const n = weeks.length || 1;
  return { weeks, avgPerWeek: { runs: Math.round((weeks.reduce((s, w) => s + w.skipped, 0) / n) * 10) / 10, minutes: Math.round(weeks.reduce((s, w) => s + w.minutes, 0) / n) } };
}
