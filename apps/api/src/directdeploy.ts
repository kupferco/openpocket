// Direct deploy, train off (OP #648, OP #669). Pure rules, no I/O.
//
// With the project setting `train_enabled` off (the default) an approved task goes out through its own feature. Nothing of ours
// holds it back, stops another deploy or cancels a run: GitHub's `deploy-production` concurrency group queues the production
// deploys of a project and never cancels one in progress (`prodconcurrency.test.ts` checks both workflow files). The
// database/workflow gate stays a merge-time rule (`heavyDeployBlockers`).
//  - Switching the train on or off is refused while any batch is in flight or has people on board.

/** Why the switch can not be flipped now, or null. */
export function switchBlock(batches: { id: number; status: string; members: number }[]): string | null {
  const busy = batches.find((b) => ['departing', 'merging', 'deploying', 'stalled'].includes(b.status));
  if (busy) return `A prod deploy is in flight (batch ${busy.id}, ${busy.status}). Switch the train after it is live, or release it first.`;
  const open = batches.find((b) => b.status === 'open' && b.members > 0);
  if (open) return `Tasks are waiting on the prod train (batch ${open.id}). Switch the train after they are live.`;
  return null;
}
