// Task parts and sub-state, stored (OP #366 R-H). `tasks.parts` is a set of kind flags (a task can be several things),
// `tasks.substate` says where inside its state it is. Both are written by updateTask / createTask whenever what they
// are derived from changes. The old `kind`, `kind_also`, `change_type` and `task_type` columns stay, read-only in spirit,
// for one release; nothing is dropped. Backfill for existing rows is in schema.sql (same rules, in SQL).
import type { Kind } from './kind.js';

export interface Parts { database: boolean; code: boolean; workflow: boolean; review: boolean; plan: boolean }

export interface PartsInput { kind: string | null; kindAlso: string[] | null; taskType: string | null }

// Same mapping as taskFacts: preview = code, planning (or task type planning) = plan.
export function partsOf(t: PartsInput): Parts {
  const kinds = [t.kind, ...(t.kindAlso ?? [])] as (Kind | null)[];
  return {
    database: kinds.includes('database'),
    code: kinds.includes('preview'),
    workflow: kinds.includes('workflow'),
    review: kinds.includes('review'),
    plan: t.taskType === 'planning' || kinds.includes('planning'),
  };
}

export interface SubstateInput { state: string; prodState: string | null; checks: string | null; previewDeploy: string | null; conflicts: boolean; runActive: boolean; manual: boolean }

// Where inside the stage the task is, one word; null when the stage says it all.
export function substateOf(t: SubstateInput): string | null {
  if (t.state === 'merged') return t.prodState ?? 'deploying';
  if (t.state === 'working' || t.state === 'queued') return t.runActive ? 'running' : null;
  if (t.state === 'pr_open' || t.state === 'preview_ready') {
    if (t.manual) return 'manual_step';
    if (t.conflicts) return 'conflict';
    if (t.checks === 'running') return 'checks_running';
    if (t.checks === 'failed') return 'checks_failed';
    if (t.previewDeploy === 'running') return 'preview_building';
    if (t.previewDeploy === 'failed' || t.previewDeploy === 'cancelled') return 'preview_failed';
    return 'ready';
  }
  return null;
}
