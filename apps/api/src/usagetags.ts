// What a coding run was for, provider-neutral (OP #716, part 1 of plan #701). Pure rules, shared by the recorder and tests.
export const USAGE_PURPOSES = ['first_run', 'follow_up', 'steer', 'send_back', 'plan', 'plan_answer', 'diagnosis', 'investigation', 'conflict_resolver', 'autopilot', 'retry', 'other'] as const;
export type UsagePurpose = (typeof USAGE_PURPOSES)[number];

export interface PurposeInput {
  entryKind: string;                 // run_usage.kind: session, resolve, attempt
  taskType: string | null;           // tasks.task_type: change, planning, diagnosis
  roundKind: string | null;          // task_rounds.kind of the round that ran
  autoAction?: string | null;        // task_rounds.auto_action when the round was autopilot's
  investigating?: boolean;           // an investigate-only run (failure.investigating)
}

export function usagePurpose(i: PurposeInput): UsagePurpose {
  if (i.entryKind === 'resolve') return 'conflict_resolver';
  if (i.entryKind === 'attempt') return 'retry';
  if (i.investigating) return 'investigation';
  if (i.taskType === 'diagnosis') return 'diagnosis';
  if (i.roundKind === 'autopilot') return i.autoAction === 'send_back' ? 'send_back' : i.autoAction?.startsWith('rerun') ? 'retry' : 'autopilot';
  if (i.taskType === 'planning') return i.roundKind === 'start' || !i.roundKind ? 'plan' : 'plan_answer';
  switch (i.roundKind) {
    case 'start': return 'first_run';
    case 'followup': return 'follow_up';
    case 'steer': return 'steer';
    case 'machine': return 'retry';
    default: return 'other';
  }
}

// Which company's model did the work. The coder names the agent; Claude is Anthropic, Grok is xAI.
export function providerOf(coder: string | null | undefined): string {
  switch ((coder ?? 'claude').toLowerCase()) {
    case 'grok': return 'xai';
    case 'codex': case 'openai': return 'openai';
    case 'gemini': return 'google';
    default: return 'anthropic';
  }
}
