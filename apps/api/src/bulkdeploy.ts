import { idRef } from './taskref.js';
import type { Kind } from './kind.js';
import { GATES, bulkBlock, isAgentBusyState } from './gates.js';

// Bulk deploy: which of the chosen tasks can go to prod now, which are skipped and why,
// and the one key the single confirmation code is bound to. Pure, so it is tested without GitHub.

export interface BulkCandidate {
  id: number;
  title: string;
  projectId: number;
  state: string;
  runActive: boolean;
  prNumber: number | null;
  prOpen: boolean;
  headSha: string | null;
  checksFailed: string[];
  checksPending: string[];
  kind?: Kind | null;
  kindAlso?: Kind[];
}

export interface BulkPlan {
  eligible: BulkCandidate[];
  skipped: { id: number; title: string; reason: string }[];
}

export function bulkSkipReason(c: BulkCandidate, force: boolean): string | null {
  const refused = GATES.bulkRefuses[c.state];
  if (refused) return refused;
  if (c.runActive || isAgentBusyState(c.state)) return 'Claude is still working on it';
  // Database and workflow tasks are never part of a bulk deploy, not even forced.
  const heavy = bulkBlock({ kind: c.kind ?? null, kindAlso: c.kindAlso ?? [] });
  if (heavy && c.kind) return heavy;
  if (!c.prNumber || c.state === 'closed' || !c.prOpen) return 'no open pull request';
  if (!force && c.checksFailed.length) return `checks are failing (${c.checksFailed.join(', ')})`;
  if (!force && c.checksPending.length) return 'checks are still running';
  return null;
}

export function planBulk(candidates: BulkCandidate[], force = false): BulkPlan {
  const plan: BulkPlan = { eligible: [], skipped: [] };
  const seen = new Set<number>();
  for (const c of candidates) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const reason = bulkSkipReason(c, force);
    if (reason) plan.skipped.push({ id: c.id, title: c.title, reason });
    else plan.eligible.push(c);
  }
  return plan;
}

// One key for the whole selection: project, every task and its commit. Changing the selection or a commit needs a new code.
export const bulkKey = (projectId: number, eligible: { id: number; headSha: string | null }[]): string =>
  `prod-bulk:${projectId}:${[...eligible].sort((a, b) => a.id - b.id).map((c) => `${c.id}@${c.headSha ?? ''}`).join(',')}`;

export const skippedLines = (skipped: BulkPlan['skipped']): string =>
  skipped.map((s) => `${idRef(s.id)} ${s.title}: ${s.reason}`).join('; ');
