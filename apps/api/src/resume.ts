// A deploy the owner already confirmed ("deploy to prod", code said) that was left
// out because of a merge conflict. When the send-back fixes the conflict, the
// deploy goes ahead on that earlier approval, but only if the fix did nothing
// beyond resolving the merge and the checks pass. Pure, so it can be tested.
import { neverAutoReason } from './neverauto.js';

export interface ResumeDeploy {
  env: 'prod' | 'staging';
  // Prod only: the deploy was forced past failing checks.
  force: boolean;
  // The pull request's files when it was held back; the fix must leave them as they are.
  files: string[];
  at: string;
  // Automatic send-backs already made for this approved deploy (see MAX_AUTO_RETRIES).
  retries?: number;
  // Conflicting files when known (never-auto files then go to the owner).
  conflictFiles?: string[];
}

// An approved deploy that GitHub refuses for a conflict or an out-of-date branch is sent back to
// update from main by itself, this many times. Then it needs the owner.
export const MAX_AUTO_RETRIES = 2;

export type RetryPlan = { action: 'retry'; attempt: number } | { action: 'give_up'; why: string };

export function retryPlan(r: ResumeDeploy | null | undefined): RetryPlan {
  const used = r?.retries ?? 0;
  if (used >= MAX_AUTO_RETRIES) return { action: 'give_up', why: `it was sent back to update ${MAX_AUTO_RETRIES} times and still can't be merged` };
  return { action: 'retry', attempt: used + 1 };
}

// The one decision every path that ends in a merge makes when the branch conflicts with main (direct deploy,
// prod batch, "deploy after", train): send it back to update from main by itself, keeping the owner's approval,
// or hand it to the owner with a plain reason. `conflictFiles` is only passed when the conflicting files are known.
export type ConflictPlan = { action: 'send_back'; attempt: number } | { action: 'needs_you'; why: string };

export function conflictPlan(held: ResumeDeploy | null | undefined, conflictFiles: string[] = []): ConflictPlan {
  const never = conflictFiles.map((f) => ({ f, why: neverAutoReason(f) })).find((x) => x.why);
  if (never) return { action: 'needs_you', why: `the conflict is in ${never.f} (${never.why}), which is never merged automatically` };
  const p = retryPlan(held);
  return p.action === 'retry' ? { action: 'send_back', attempt: p.attempt } : { action: 'needs_you', why: p.why };
}

export const AUTO_RETRY_BRIEF =
  'Update this branch from the default branch and resolve any merge conflicts. Change nothing else: no new features, no refactors, no extra files. ' +
  'Keep the same set of changed files. This is an automatic retry of a deploy the owner already approved.';

export type ResumeVerdict =
  | { action: 'go'; why: string }
  | { action: 'wait' }
  | { action: 'ask'; why: string };

export const sameFiles = (a: string[], b: string[]): boolean => {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((f) => y.has(f));
};

// A conflict, or GitHub refusing the merge because the branch is out of date or not mergeable.
export const isConflictSkip = (reason: string): boolean =>
  /^(Has merge conflicts|Conflicted with #)/.test(reason) || /^GitHub refused the merge:.*(conflict|out of date|not mergeable|was modified|behind)/i.test(reason);

export function resumeVerdict(
  r: ResumeDeploy,
  now: { runActive: boolean; conflicts: boolean; checks: 'passed' | 'running' | 'failed' | null; files: string[] | null },
): ResumeVerdict {
  if (now.runActive || now.conflicts) return { action: 'wait' };
  if (now.checks === 'failed' && !r.force) return { action: 'ask', why: 'checks fail after the fix' };
  // No checks seen yet may only be the moment after the push: wait for them to show up.
  if (now.checks === 'running' || now.checks === null) return { action: 'wait' };
  if (!now.files || !sameFiles(r.files, now.files)) return { action: 'ask', why: 'the fix changed more than the merge resolution' };
  return { action: 'go', why: `the fix only resolved the merge conflict and checks passed` };
}
