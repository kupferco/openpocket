// Staging, QA and approvals (OP #556, plan #554 part 2): the pure rules. Storage is repos/releases.ts, the work is stagingengine.ts.
//
// Decisions this file carries (owner's answers, plan #554):
//  - two project rules, `use_staging` and `require_qa` (QA needs staging), both default off. Staging off: Building, Live, and
//    Next goes straight to prod; `staging` is not maintained and may drift;
//  - staging holds ONE feature at a time; the others wait in a queue in request order ("Staging is busy with feature #3");
//    the slot frees when QA approves or sends back (or the feature goes to prod, or goes Back to Building);
//  - with staging on and QA off, "both" is allowed: prod first, then staging catches up;
//  - QA can view, approve and send back (an optional reason each); prod is locked until QA approves when QA is required;
//  - a send back or Back to Building reverts the feature off `staging` (the swap), the next queued feature is merged in after.
import { featureMergeSubject } from './runnames.js';
import type { ReleaseState, Rules } from './releases.js';

export const STAGES = ['building', 'ready_for_qa', 'qa_approved', 'on_staging', 'live'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGING_STATES = ['queued', 'on_staging'] as const;
export type StagingState = (typeof STAGING_STATES)[number];

export const STAGING_BRANCH = 'staging';

/** Turning staging off turns QA off. */
export const effectiveRules = (r: { useStaging: boolean; requireQa: boolean }): Rules => ({ useStaging: r.useStaging, requireQa: r.useStaging && r.requireQa });

/** What each stage says on the timeline (one line, the sketch's words). */
export function stageDescription(r: Rules, stage: string): string {
  switch (stage) {
    case 'building': return r.useStaging ? (r.requireQa ? 'Tasks are added and approved into the feature.' : 'Tasks are added and approved. Next puts it on staging, or skips staging.') : 'Straight to prod, staging is not updated.';
    case 'ready_for_qa': return 'On staging, waiting for QA to test it.';
    case 'qa_approved': return 'QA has approved, so prod is open.';
    case 'on_staging': return 'On staging. Skips QA: Next goes to prod, then staging catches up.';
    case 'live': return 'Live. All its tasks went out in one deploy.';
    default: return '';
  }
}

export type NextAction = 'to_staging' | 'to_prod' | 'wait_for_qa' | 'none';
export interface NextStep { action: NextAction; label: string; held: string | null; /** staging on, QA off: prod first is a second choice */ canSkipStaging: boolean }

/** What the Next button does and is called, by the rules and the stage. Prod is locked until QA approves when QA is required. */
export function nextStep(rules: Rules, stage: string): NextStep {
  const none = (held: string | null): NextStep => ({ action: 'none', label: 'Next', held, canSkipStaging: false });
  if (stage === 'live') return none('This feature is live.');
  if (!rules.useStaging) return stage === 'building' ? { action: 'to_prod', label: 'Approve', held: null, canSkipStaging: false } : none(null);
  if (stage === 'building') return { action: 'to_staging', label: rules.requireQa ? 'Ready for QA' : 'Deploy to staging', held: null, canSkipStaging: !rules.requireQa };
  if (stage === 'ready_for_qa') return { action: 'wait_for_qa', label: 'Approve', held: 'Prod is locked until QA approves.', canSkipStaging: false };
  if (stage === 'qa_approved' || stage === 'on_staging') return { action: 'to_prod', label: 'Approve', held: null, canSkipStaging: false };
  return none(null);
}

/** Why the feature may not go to prod from this stage; null when it may. `skipStaging` is the "prod first, then staging catches up" choice. */
export function prodBlocker(rules: Rules, stage: string, skipStaging: boolean): string | null {
  if (!rules.useStaging) return stage === 'building' ? null : 'This feature is not building any more.';
  if (stage === 'qa_approved' || stage === 'on_staging') return null;
  if (stage === 'ready_for_qa') return 'Prod is locked until QA approves.';
  if (stage === 'building') {
    if (rules.requireQa) return 'QA approval is required: put the feature on staging first.';
    return skipStaging ? null : 'Put the feature on staging first, or choose to skip it (prod first, then staging catches up).';
  }
  return 'This feature is not building any more.';
}

/** Back goes to Building from staging or QA; never once it is going out or live. */
export function backBlocker(state: ReleaseState, stage: string): string | null {
  if (state === 'going_out') return 'This feature is going out, so it can not go back. Revert it after it is live.';
  if (state !== 'open') return `This feature is ${state}.`;
  if (stage === 'building') return 'This feature is already building.';
  return null;
}

// ---- The staging slot: one feature at a time ---------------------------------------------------------------------------

export interface SlotView { id: number; number: number; state: ReleaseState; stagingState: string | null; stagingRequestedAt: string | null }

/** Why this feature must wait for staging; null when the slot is free (or already its own). */
export function stagingBlocker(all: SlotView[], id: number): string | null {
  const holder = all.find((r) => r.id !== id && r.stagingState === 'on_staging');
  return holder ? `Staging is busy with feature #${holder.number}.` : null;
}

/** The queue, in request order. */
export function stagingQueue(all: SlotView[]): SlotView[] {
  return all
    .filter((r) => r.state === 'open' && r.stagingState === 'queued' && r.stagingRequestedAt)
    .sort((a, b) => Date.parse(a.stagingRequestedAt!) - Date.parse(b.stagingRequestedAt!) || a.id - b.id);
}

/** Who gets the slot when it frees: the earliest request. Nobody while someone holds it. */
export function nextForStaging(all: SlotView[]): SlotView | null {
  if (all.some((r) => r.stagingState === 'on_staging')) return null;
  return stagingQueue(all)[0] ?? null;
}

/** 1-based place in the queue, for "second in line"; null when not queued. */
export const queuePosition = (all: SlotView[], id: number): number | null => {
  const i = stagingQueue(all).findIndex((r) => r.id === id);
  return i < 0 ? null : i + 1;
};

// ---- Merges and messages -----------------------------------------------------------------------------------------------

export const stagingPullTitle = (ref: string, title: string): string => featureMergeSubject(ref, title, 'staging');
export const stagingRevertTitle = (number: number): string => `Take feature #${number} off staging`;
export const catchUpMessage = (main: string): string => `Bring ${STAGING_BRANCH} up to date with ${main} after prod`;

// ---- QA decisions -------------------------------------------------------------------------------------------------------

/** QA decides only while the feature waits on staging for QA. The role check (`feature.qa_approve`) is made by the engine. */
export function qaBlocker(rules: Rules, state: ReleaseState, stage: string): string | null {
  if (!rules.requireQa) return 'QA approval is not required for this project.';
  if (state !== 'open') return `This feature is ${state}.`;
  if (stage !== 'ready_for_qa') return stage === 'qa_approved' ? 'QA already approved this feature.' : 'This feature is not waiting for QA.';
  return null;
}

// ---- Notifications (one event per stage, the existing dispatch decides who hears about it) -------------------------------

export type StageEventKind = 'ready_for_qa' | 'on_staging' | 'qa_approved' | 'qa_sent_back' | 'staging_queued' | 'staging_started';
export interface FeatureStageEvent { kind: 'feature.stage'; stage: StageEventKind; releaseId: number; projectId: number; actorUserId: number | null; reason: string | null }

/** The four-part shape: status for the title, one plain sentence, the next step, the reason when given. */
export function stageAnnouncement(stage: StageEventKind, f: { number: number; title: string }, reason: string | null): { status: string; summary: string; action: string; body: string | null } {
  const n = `feature #${f.number} ${f.title}`;
  const body = reason ? `Reason: ${reason}` : null;
  switch (stage) {
    case 'ready_for_qa': return { status: 'Feature ready for QA', summary: `${n} is on staging and waits for QA.`, action: 'Test it on staging, then approve it or send it back.', body };
    case 'on_staging': return { status: 'Feature on staging', summary: `${n} is on staging.`, action: 'Look at it, then send it to prod.', body };
    case 'qa_approved': return { status: 'QA approved a feature', summary: `QA approved ${n}.`, action: 'Prod is open: send it out when you are ready.', body };
    case 'qa_sent_back': return { status: 'QA sent a feature back', summary: `QA sent ${n} back to Building.`, action: reason ? 'Read the reason, fix it and try again.' : 'Ask QA what to fix, then try again.', body };
    case 'staging_queued': return { status: 'Feature waits for staging', summary: `${n} waits: staging holds another feature.`, action: 'Nothing to do, it goes in when the slot frees.', body };
    case 'staging_started': return { status: 'Feature moved onto staging', summary: `${n} left the queue and is on staging.`, action: 'Nothing to do.', body };
  }
}
