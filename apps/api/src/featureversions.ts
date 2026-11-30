// Feature versions on the warm preview host (OP #557, plan #554 part 3, decision 3 and "Interaction with plan #475").
// Pure. A feature branch is one more version in the dropdown, next to the task branches: "Whole feature #n", listed first,
// warmed when it has more than one task merged in, evicted when the feature is Live or closed. It reuses planHost (previewhost.ts)
// unchanged by being a VersionTask with ids that cannot clash with a task's: the host's slot id is FEATURE_SLOT_BASE + the
// release id, and the number in its address is FEATURE_NUMBER_BASE + the feature number (`f<n>--<label>.<domain>`).
import { FEATURE_NUMBER_BASE, type VersionTask } from './previewhost.js';
export { FEATURE_NUMBER_BASE };

export const FEATURE_SLOT_BASE = 1_000_000_000;

export const featureSlotId = (releaseId: number): number => FEATURE_SLOT_BASE + releaseId;
export const isFeatureSlotId = (id: number): boolean => id > FEATURE_SLOT_BASE;
export const releaseIdOfSlot = (id: number): number | null => (isFeatureSlotId(id) ? id - FEATURE_SLOT_BASE : null);
export const featureVersionNumber = (featureNumber: number): number => FEATURE_NUMBER_BASE + featureNumber;
export const isFeatureNumber = (n: number): boolean => n > FEATURE_NUMBER_BASE;
export const featureNumberOf = (n: number): number | null => (isFeatureNumber(n) ? n - FEATURE_NUMBER_BASE : null);
/** The address label of a feature version: `f<n>`; a task's is `t<n>` (previewhost.ts `versionName`). */
export const featureVersionName = (featureNumber: number): string => `f${featureNumber}`;

export interface FeatureForHost {
  id: number;
  number: number;
  title: string;
  branch: string;
  headSha: string | null;
  state: 'open' | 'going_out' | 'live' | 'closed';
  solo: boolean;
  /** Tasks merged into the feature branch right now. */
  mergedTasks: number;
  /** Does any task in it change something visual (needs a preview)? */
  needsPreview: boolean;
  /** Has the feature branch been pushed (the first merge creates it)? */
  hasBranch: boolean;
}

/**
 * The feature as a version the host rules understand. A solo feature is a task of one and has no version of its own (its task
 * already is one). Listed from the first merged task on; pre-warmed only from the second (`noPrewarm`), because with one task
 * the task's own version shows the same code. Opening it in the switcher always works.
 */
export function featureVersion(f: FeatureForHost): VersionTask | null {
  if (f.solo || f.mergedTasks < 1) return null;
  const ended = f.state === 'live' || f.state === 'closed';
  return {
    taskId: featureSlotId(f.id), number: featureVersionNumber(f.number), title: f.title, branch: f.branch, headSha: f.headSha,
    needsPreview: f.needsPreview, stage: ended ? 'other' : 'ready', ended, hasBranch: f.hasBranch,
    feature: true, noPrewarm: f.mergedTasks < 2,
  };
}

export const featureVersions = (fs: FeatureForHost[]): VersionTask[] => fs.flatMap((f) => { const v = featureVersion(f); return v ? [v] : []; });

/** The text a person sees for a version in the switcher. */
export const versionLabel = (v: { feature?: boolean; number: number; title: string }): string =>
  v.feature ? `Whole feature #${featureNumberOf(v.number) ?? v.number} ${v.title}` : `#${v.number} ${v.title}`;
