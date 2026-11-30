import { sayPlanSummary, type SchemaPlan } from './atlasplan.js';

// Production schema approval (OP T32, plan 5.3 production row, 5.6, 9, decision 13). Before a promote that
// includes a schema change, the Atlas plan is applied to the Neon `main` branch ONLY after its own spoken
// approval: the plan in plain words, whether it loses data and its hash are read out; the hash is re-checked
// immediately before applying; applying happens right before the production fast-forward, from the job runner,
// never in the Vercel build. `schema_waits` (env `prod`) holds the promote until approved. An abort or a
// refusal leaves production untouched. Everything outside is injected, so this is tested with mocks.
//
// Nothing in this file can reach `main` except `applyProdSchema`, and that reads the approval itself
// instead of trusting its caller.

export interface ProdSchemaPorts {
  /** The plan that would bring the Neon `main` branch to the desired schema (read only). */
  plan(): Promise<SchemaPlan>;
  /** The open prod wait: its plan hash and whether the owner approved it. */
  openWait(): Promise<{ hash: string; approved: boolean } | null>;
  /** Opens the wait for this plan, replacing any older open one (so a changed plan is asked about again). */
  recordWait(plan: SchemaPlan): Promise<void>;
  /** Re-plans and applies to `main` only if the plan still has this hash. */
  applyIfUnchanged(hash: string): Promise<'applied' | 'noop' | 'changed'>;
  resolveWait(): Promise<void>;
}

export type SchemaGate =
  | { kind: 'none' }
  | { kind: 'approved'; hash: string }
  | { kind: 'needs_approval'; hash: string; note: string; lines: string[]; destructive: string[] };

/** Read-only: is there a schema change, and has this exact plan been approved? Opens/refreshes the wait when not. */
export async function checkProdSchema(p: ProdSchemaPorts): Promise<SchemaGate> {
  const plan = await p.plan();
  if (plan.empty) {
    if (await p.openWait()) await p.resolveWait(); // the change is already there, nothing to approve
    return { kind: 'none' };
  }
  const wait = await p.openWait();
  if (wait?.approved && wait.hash === plan.hash) return { kind: 'approved', hash: plan.hash };
  // New, changed after an earlier approval, or not approved yet: (re)open the wait, which clears any old approval.
  if (!wait || wait.hash !== plan.hash) await p.recordWait(plan);
  return {
    kind: 'needs_approval', hash: plan.hash, lines: plan.lines, destructive: plan.destructive,
    note: `This release changes the production database. ${sayPlanSummary(plan)} Plan ${plan.hash.slice(0, 8)}. Nothing was changed. Approve the database change first, then promote again.`,
  };
}

export type ProdApply = { kind: 'applied' | 'noop' } | { kind: 'refused'; note: string };

/** Applies the approved plan to `main`. Refused without an approval for exactly this hash, or when the plan changed. */
export async function applyProdSchema(p: ProdSchemaPorts, hash: string): Promise<ProdApply> {
  const wait = await p.openWait();
  if (!wait?.approved || wait.hash !== hash) return { kind: 'refused', note: 'The database change is not approved, so I did not touch the production database.' };
  const r = await p.applyIfUnchanged(hash);
  if (r === 'changed') {
    // Whatever was approved is no longer the plan: drop the approval and ask again.
    const fresh = await p.plan();
    if (!fresh.empty) await p.recordWait(fresh);
    return { kind: 'refused', note: 'The database plan changed after you approved it, so I applied nothing. Ask again to hear the new plan.' };
  }
  await p.resolveWait();
  return { kind: r };
}

/** Abort: the wait is closed, nothing was or will be applied. */
export async function abortProdSchema(p: ProdSchemaPorts): Promise<{ note: string }> {
  await p.resolveWait();
  return { note: 'Cancelled. The production database and the production branch were not changed.' };
}
