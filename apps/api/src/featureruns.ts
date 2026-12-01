// Runs with (OP #672): one machine and one agent per feature, and the stage a task shows inside a feature. Pure rules.
// Every task of a feature, its checks and the feature preview run on the feature's machine with the feature's agent.
import type { RunModel } from './models.js';

export type AgentId = 'claude-sonnet' | 'claude-opus' | 'claude-haiku' | 'copilot' | 'codex' | 'gemini' | 'grok';
export interface AgentOption { id: AgentId; label: string; connected: boolean; model: RunModel | null }
export const AGENTS: AgentOption[] = [
  { id: 'claude-sonnet', label: 'Claude Sonnet 5.5', connected: true, model: 'sonnet' },
  { id: 'claude-opus', label: 'Claude Opus 5.5', connected: true, model: 'opus' },
  { id: 'claude-haiku', label: 'Claude Haiku 5.5', connected: true, model: null },
  { id: 'copilot', label: 'GitHub Copilot', connected: true, model: null },
  { id: 'codex', label: 'OpenAI Codex', connected: true, model: null },
  { id: 'gemini', label: 'Google Gemini', connected: true, model: null },
  { id: 'grok', label: 'Grok', connected: false, model: null },
];
export const DEFAULT_AGENT: AgentId = 'claude-sonnet';
export const agentOf = (id: string | null | undefined): AgentOption => AGENTS.find((a) => a.id === id) ?? AGENTS[0]!;
export const isAgentId = (v: unknown): v is AgentId => AGENTS.some((a) => a.id === v);

/** Machine keys: 'github', 'cloud' or 'machine:<id>' for an owner's own computer. */
export const DEFAULT_MACHINE = 'github';
export const isMachineKey = (v: unknown): v is string => typeof v === 'string' && (v === 'github' || v === 'cloud' || /^machine:\d+$/.test(v));

/** The Claude model a feature's agent asks for. Only Sonnet and Opus are pinned by models.ts; null = follow the project and machine. */
export const featureModel = (agent: string | null | undefined): RunModel | null => agentOf(agent).model;

/** What stops the Runs with change: a task of the feature is running. */
export function runsWithLock(tasks: { runActive: boolean }[]): string | null {
  return tasks.some((t) => t.runActive) ? 'Locked while a task is running.' : null;
}

export function checkRunsWith(patch: { machine?: unknown; agent?: unknown }): string | null {
  if (patch.machine !== undefined && !isMachineKey(patch.machine)) return 'Pick GitHub, Cloud or one of your machines.';
  if (patch.machine === 'cloud') return 'The cloud agent is not connected yet.';
  if (patch.agent !== undefined) {
    if (!isAgentId(patch.agent)) return 'Pick one of the listed agents.';
    if (!agentOf(patch.agent as string).connected) return `${agentOf(patch.agent as string).label} is not connected yet.`;
  }
  return null;
}

// ---- the stage of a task inside a feature -----------------------------------------------------------------------------
export const FEATURE_STAGES = [
  { key: 'waiting', label: 'Needs action' }, { key: 'coding', label: 'Coding' }, { key: 'checking', label: 'Checking' },
  { key: 'previewing', label: 'Previewing' }, { key: 'awaiting', label: 'Awaiting' }, { key: 'paused', label: 'Paused' }, { key: 'in_feature', label: 'In feature' },
] as const;
export type FeatureStageKey = (typeof FEATURE_STAGES)[number]['key'];

/** The board stage of the task (`viewOf`) and its place in the feature. Live, To staging and Going live belong to the feature, so they read In feature. */
export function featureStageOf(rtState: string | null, view: string | null): FeatureStageKey {
  if (rtState === 'in_feature') return 'in_feature';
  const hit = FEATURE_STAGES.find((s) => s.key === view && s.key !== 'in_feature');
  return hit ? hit.key : view === 'staging' || view === 'deploying' || view === 'live' ? 'in_feature' : 'waiting';
}
