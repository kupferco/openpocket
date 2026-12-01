import { idParam } from './taskref.js';
// Screenshots of a task's changed screens. The PNGs live in a Cloud Storage bucket with an expiry
// (never in git); the run uploads them to /hooks/screenshots and OpenPocket keeps the list on the
// task. Names are `<page>-<state>-<viewport>-<theme>.png` (state is optional), a `-before` suffix
// marks the capture on main (shown by a later part). Only fake seeded data is ever captured.

export const VIEWPORTS = ['phone', 'desktop'] as const;
export const THEMES = ['light', 'dark'] as const;
export const MAX_SHOTS = 32; // 8 screens in all four phone/desktop, light/dark variants

export interface Shot { name: string; page: string; state: string | null; viewport: string; theme: string; before: boolean }
export interface ShotLink extends Shot { url: string; viewerUrl: string }

// Parse a file name; null when it does not follow the pattern.
export function parseShot(file: string): Shot | null {
  const m = /^([a-z0-9][a-z0-9_]*(?:-[a-z0-9_]+)*?)-(phone|desktop)-(light|dark)(-before)?\.png$/i.exec(file);
  if (!m) return null;
  const parts = m[1]!.split('-');
  return { name: file, page: parts[0]!, state: parts.length > 1 ? parts.slice(1).join('-') : null, viewport: m[2]!.toLowerCase(), theme: m[3]!.toLowerCase(), before: !!m[4] };
}

// Safe file name for the bucket and the file endpoint: no folders, only the pattern.
export const validShotName = (n: string): boolean => n.length <= 120 && parseShot(n) !== null;

export const shotObject = (taskId: number, name: string): string => `task-${taskId}/${name}`;

// Keep the valid names, no duplicates, at most MAX_SHOTS, after shots first then before.
export function cleanShots(names: string[]): string[] {
  return [...new Set(names.filter(validShotName))].slice(0, MAX_SHOTS);
}

export function shotLinks(taskId: number, names: string[] | null | undefined, base: string, rev: string | null): ShotLink[] {
  const v = rev ? `&v=${encodeURIComponent(rev)}` : '';
  return cleanShots(names ?? [])
    .map((n) => parseShot(n)!)
    .filter((s) => !s.before)
    .map((s) => ({
      ...s,
      url: `${base}/api/tasks/${taskId}/shot?name=${encodeURIComponent(s.name)}${v}`,
      viewerUrl: `${base}/shots?task=${idParam(taskId)}&name=${encodeURIComponent(s.name)}${v}`,
    }));
}

// For the assistant: "6 screenshots, 2 pages changed".
export function shotsText(shots: { page: string }[] | null | undefined): string {
  if (!shots || !shots.length) return '';
  const pages = new Set(shots.map((s) => s.page)).size;
  return `${shots.length} screenshot${shots.length === 1 ? '' : 's'}, ${pages} page${pages === 1 ? '' : 's'} changed, shown on the task card.`;
}

// Storage contract. Where review screenshots live: a Cloud Storage bucket with expiry, never git.
// Images only matter during review, and PNGs committed to a task branch reach
// main on merge and stay in history for good. This file is the storage contract:
// object names, the expiry rule for the bucket, the rule text for sessions and
// the check that finds PNGs that ended up in git anyway.

export const SHOT_EXPIRY_DAYS = 30;

// Folder the old plan committed to; kept only to recognise (and refuse) it.
const GIT_FOLDER = /^docs\/screenshots\/task-\d+\//;
// `<page>-<state>-<viewport>-<theme>[-before].png`
const NAME = /^[a-z0-9][a-z0-9_-]*\.png$/i;

export const shotBucket = (project: string, region: string): string => `openpocket-shots-${project}-${region}`;

// Object name inside the bucket: one folder per project and task, so a task's
// images are listed and deleted together. null for a name that is not a plain PNG name.
export function repoShotObject(repo: string, taskId: number, name: string): string | null {
  if (!NAME.test(name) || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(taskId) || taskId < 1) return null;
  return `${repo}/task-${taskId}/${name.toLowerCase()}`;
}

// Lifecycle rule for the bucket (gcloud storage buckets update --lifecycle-file).
export function shotLifecycle(days = SHOT_EXPIRY_DAYS): { rule: { action: { type: 'Delete' }; condition: { age: number } }[] } {
  return { rule: [{ action: { type: 'Delete' }, condition: { age: days } }] };
}

// PNG files a PR adds under a screenshots folder (the old git-based layout):
// they must not be committed. Removed files are fine (that is the clean-up).
export function committedShots(files: { path: string; status?: string }[]): string[] {
  return files.filter((f) => f.status !== 'removed' && GIT_FOLDER.test(f.path) && /\.png$/i.test(f.path)).map((f) => f.path);
}

// Added to the brief of tasks with visual changes.
export function shotRules(): string {
  return [
    'Screenshots for review:',
    '- Never commit screenshot PNGs to the branch (not under docs/screenshots/task-<n>/ or anywhere else).',
    `  They are uploaded to OpenPocket's storage bucket and expire after ${SHOT_EXPIRY_DAYS} days.`,
    '- Write them to a folder outside the repository (for example $RUNNER_TEMP/shots), named',
    '  `<page>-<state>-<viewport>-<theme>[-before].png`, and take them only from a build on fake seeded data and the test login.',
  ].join('\n');
}
