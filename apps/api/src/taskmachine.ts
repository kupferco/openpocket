import type { EventType } from './events.js';

// XState SPIKE (plan #366 layer 2 preview). Read-only and pure: a plain data description of today's
// task states and the events from events.ts that move between them, shaped like an XState machine
// config (`initial`, `states`, `on`) so it can be handed to `createMachine` later. Nothing imports
// this to decide behaviour; the dispatcher's handlers (eventhandlers.ts) are what runs today.
// Verdict: docs/plans/366-central-task-rules-audit/xstate-verdict.md

export interface MachineConfig { id: string; initial: string; states: Record<string, { on?: Partial<Record<EventType, string[]>> }> }

export const taskMachine: MachineConfig = {
  id: 'task',
  initial: 'queued',
  states: {
    backlog: { on: {} },
    awaiting: { on: {} },
    queued: { on: { 'agent.finished': ['pr_open', 'failed'], 'agent.run_ended': ['failed', 'stopped'] } },
    working: { on: { 'agent.finished': ['pr_open', 'failed', 'no_changes'], 'agent.run_ended': ['failed', 'stopped'] } },
    pr_open: { on: { 'preview.ready': ['preview_ready'], 'pr.merged': ['merged'], 'pr.changed': ['closed'], 'checks.changed': ['pr_open'] } },
    preview_ready: { on: { 'pr.merged': ['merged'], 'pr.changed': ['closed'], 'checks.changed': ['preview_ready'] } },
    on_staging: { on: { 'deploy.reported': ['on_staging'], 'pr.merged': ['merged'] } },
    prod_queued: { on: { 'pr.merged': ['merged'] } },
    prod_skipped: { on: {} },
    merged: { on: { 'deploy.reported': ['merged'], 'deploy.observed': ['merged'] } }, // prod_state moves inside: deploying → live | failed
    failed: { on: {} },
    stopped: { on: {} },
    no_changes: { on: {} },
    closed: { on: {} },
  },
};

/** Mermaid stateDiagram of the machine, for the docs. Pure. */
export function toMermaid(m: MachineConfig = taskMachine): string {
  const lines = ['stateDiagram-v2', `  [*] --> ${m.initial}`];
  for (const [from, s] of Object.entries(m.states)) {
    for (const [ev, targets] of Object.entries(s.on ?? {})) for (const to of targets ?? []) lines.push(`  ${from} --> ${to}: ${ev}`);
  }
  return lines.join('\n');
}
