// In-between and final rounds (OP #479).
//
// A follow-up that is still being iterated is an "in-between" round: the pipeline runs typecheck,
// targeted tests and the build. The signal is one PR label, `op-light`, which the pipeline reads
// (deploy.yml, templates/deploy-cloudrun.yml). No label means a full check, so every failure of this
// machinery falls back to the full run. OP #534: the preview no longer depends on it; a preview task
// gets its preview on every round that changes code (the op-preview label, previewrule.ts).
//
// The round becomes final when the owner marks the task ready, approves, asks for a full check, or
// deploys anywhere: the label is removed, and on that event the pipeline runs only what the light round
// left out (the full test suite and the browser check), never the preview again for the same commit.
// Nothing reaches merge, staging or prod while the label was on: the first deploy call only removes it
// and says to wait for the full check (`mustFullCheckFirst`).
export const LIGHT_LABEL = 'op-light';
export type RoundMode = 'in_between' | 'final';

export const roundModeText = (mode: RoundMode | null): string =>
  mode === 'in_between' ? 'In-between round: checks for what changed' : mode === 'final' ? 'Final round: full checks' : '';

// Only follow-ups on an open PR are in-between; the first round and every other case is final.
export const modeForFollowUp = (task: { prNumber: number | null }): RoundMode => (task.prNumber ? 'in_between' : 'final');

export const hasLightLabel = (labels: readonly string[] | null | undefined): boolean => !!labels?.includes(LIGHT_LABEL);

// Deploy gate: a task whose latest round was in-between has no full check on its head yet.
export const mustFullCheckFirst = (mode: RoundMode | null, labels: readonly string[] | null | undefined): boolean =>
  mode === 'in_between' || hasLightLabel(labels);

export const FULL_CHECK_STARTED = 'The last round only ran the checks for what changed. The full tests are running now: try again when they pass.';
