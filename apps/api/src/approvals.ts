// Approvals core (OP #439, part 2 of plan #434). Pure rules; `repos/approvals.ts` reads and writes the rows.
//
// Approvers are never a role: the approval rules (policies) name members per leg (tech, design, business; the labels are
// renamable per org, up to three legs) and per environment (staging, prod). Any member except a viewer can be named. Every task
// knows its approvers when it is created; when nobody is named for a leg, the org owner stands in, so there is always one.
// A new org has one leg: the owner approves, as today. The agent is a normal project member (autopilot adds it), with the same
// per-member limits, plus guardrails: never owner or admin, never the never-bypass list, never above the project's risk limit.
import { can, type Role } from './permissions.js';
import { neverAutoReason } from './neverauto.js';

export type Environment = 'staging' | 'prod';
export const ENVIRONMENTS: readonly Environment[] = ['staging', 'prod'];
export const MAX_LEGS = 3;
export const DEFAULT_LEG_LABELS = ['Tech', 'Design', 'Business'] as const;

/** A member as the rules see them. The agent has `agent: true` and no user id. */
export interface Member {
  userId: number | null;
  agent: boolean;
  role: Role;
  /** Approval limit: highest risk score they may approve (0 to 1); null = no cap beyond the project's rules. */
  riskLimit: number | null;
  /** Change kinds they may approve; null = any. */
  kinds: string[] | null;
  /** Legs they may approve; null = any. */
  legs: number[] | null;
  /** Explicit "override approval rules" permission; null = the role default (project admin and above). */
  canOverride: boolean | null;
}

export interface PolicyLeg { leg: number; label: string; role?: string | null; userId?: number | null }
export interface ResolvedApprover { leg: number; label: string; userId: number | null; agent: boolean; fallback: boolean }

const keyOf = (m: Pick<Member, 'userId' | 'agent'>) => (m.agent ? 'agent' : `u${m.userId}`);

/**
 * The approvers of one environment. `legs` is how many legs the layered setting asks for (first N of the policy; a leg the policy
 * does not define is still needed and falls to the owner). Each leg lists every eligible named member; an empty leg is the owner.
 */
export function resolveApprovers(policy: PolicyLeg[], members: Member[], legCount: number, ownerId: number, labels: readonly string[] = DEFAULT_LEG_LABELS): ResolvedApprover[] {
  const out: ResolvedApprover[] = [];
  const n = Math.min(Math.max(legCount, 1), MAX_LEGS);
  for (let leg = 1; leg <= n; leg++) {
    const label = policy.find((p) => p.leg === leg)?.label ?? labels[leg - 1] ?? `Leg ${leg}`;
    const named = new Map<string, ResolvedApprover>();
    for (const p of policy.filter((x) => x.leg === leg)) {
      for (const m of members) {
        if (!can(m.role, 'be_named_approver')) continue;
        if (m.legs && !m.legs.includes(leg)) continue;
        const byUser = p.userId != null && !m.agent && m.userId === p.userId;
        const byRole = p.role != null && m.role === p.role;
        if (byUser || byRole) named.set(keyOf(m), { leg, label, userId: m.userId, agent: m.agent, fallback: false });
      }
    }
    if (named.size) out.push(...named.values());
    else out.push({ leg, label, userId: ownerId, agent: false, fallback: true });
  }
  return out;
}

/** Staging by default needs only the first (engineering) leg, prod every configured one. */
export const DEFAULT_LEGS: Record<Environment, number> = { staging: 1, prod: 1 };

/** An agent may be at most a contributor, and its limit never exceeds the project's risk limit (Q19, Q12). */
export function agentMemberDefaults(projectRiskLimit: number): Pick<Member, 'role' | 'riskLimit' | 'kinds' | 'legs' | 'canOverride' | 'agent' | 'userId'> {
  return { userId: null, agent: true, role: 'contributor', riskLimit: projectRiskLimit, kinds: null, legs: null, canOverride: false };
}

export function checkMemberLimit(input: { actorRole: Role; riskLimit: number | null; projectRiskLimit: number; agent: boolean; targetRole?: Role }): string | null {
  if (!can(input.actorRole, 'set_member_limits')) return 'Only owners and admins change approval limits.';
  if (input.riskLimit !== null && (input.riskLimit < 0 || input.riskLimit > 1)) return 'A limit is a risk score from 0 to 1.';
  if (input.agent && input.riskLimit !== null && input.riskLimit > input.projectRiskLimit) return `The agent's limit can't be above the project's risk limit (${input.projectRiskLimit}).`;
  if (input.agent && input.riskLimit === null) return "The agent needs a limit, no higher than the project's risk limit.";
  if (input.agent && (input.targetRole === 'owner' || input.targetRole === 'admin')) return 'The agent can never be an owner or an admin.';
  return null;
}

/** Whether a member may override a task's approval rules (default: project admin and above). */
export function mayOverrideRules(m: Pick<Member, 'role' | 'canOverride' | 'agent'>): boolean {
  if (m.agent) return false;
  return m.canOverride ?? can(m.role, 'override_approval_rules');
}

export interface Rules { fourEyes: boolean; noSelf: boolean; eligibleApprovers: number }
export interface DecisionInput {
  member: Member;
  leg: number;
  /** The approvers resolved for this task and environment. */
  approvers: ResolvedApprover[];
  risk: number;
  kind: string | null;
  files: string[];
  creatorId: number | null;
  rules: Rules;
  /** Approvals already given on this task and environment, by leg, with who gave them. */
  given?: { leg: number; userId: number | null; agent: boolean }[];
  zeroHuman?: boolean;
  projectRiskLimit: number;
}
export type Verdict = { ok: true } | { ok: false; reason: string; handOver: boolean };

const refuse = (reason: string, handOver = false): Verdict => ({ ok: false, reason, handOver });

/** Never-bypass: the agent never approves these, whatever its limit or the org setting. */
export const neverBypass = (files: string[]): string[] => [...new Set(files.map(neverAutoReason).filter((r): r is string => !!r))];

export function mayApprove(i: DecisionInput): Verdict {
  const { member: m } = i;
  if (!can(m.role, 'be_named_approver')) return refuse('Viewers can look and comment, not approve.');
  const named = i.approvers.some((a) => a.leg === i.leg && (m.agent ? a.agent : a.userId === m.userId));
  if (!named) return refuse('The approval rules do not name this member for this step.');
  if (m.legs && !m.legs.includes(i.leg)) return refuse('This member is not allowed to approve this step.');
  if (m.kinds && i.kind && !m.kinds.includes(i.kind)) return refuse(`This member may not approve ${i.kind} changes.`, m.agent);
  if (m.riskLimit !== null && i.risk > m.riskLimit) return refuse(`The risk (${i.risk}) is above this member's limit (${m.riskLimit}).`, true);
  if (m.agent) {
    if (i.risk > i.projectRiskLimit) return refuse("The risk is above the project's risk limit.", true);
    const sensitive = neverBypass(i.files);
    if (sensitive.length) return refuse(`The agent never approves changes to ${sensitive.join(', ')}.`, true);
    if (!i.zeroHuman && m.role !== 'contributor') return refuse('The agent can only be a contributor.');
  }
  const self = !m.agent && m.userId !== null && m.userId === i.creatorId;
  if (self && i.rules.noSelf) return refuse('You started this change, so someone else has to approve it.');
  if (self && i.rules.fourEyes && i.rules.eligibleApprovers >= 2) return refuse('Four eyes: someone else has to approve this change.');
  const dup = i.given?.some((g) => g.leg === i.leg && (m.agent ? g.agent : g.userId === m.userId));
  if (dup) return refuse('Already approved.');
  return { ok: true };
}

/** Approvers who could stand in for each other: members who pass `mayApprove` on any leg, for the four-eyes "2 or more" test. */
export function eligibleCount(approvers: ResolvedApprover[]): number {
  return new Set(approvers.map((a) => (a.agent ? 'agent' : `u${a.userId}`))).size;
}

/** Every leg has an approval. */
export function complete(approvers: ResolvedApprover[], given: { leg: number }[]): boolean {
  const legs = new Set(approvers.map((a) => a.leg));
  return [...legs].every((l) => given.some((g) => g.leg === l));
}

/** The next legs still missing, as a plain sentence for the hand-over note and reminders. */
export function waitingOn(approvers: ResolvedApprover[], given: { leg: number }[]): string {
  const open = [...new Set(approvers.map((a) => a.leg))].filter((l) => !given.some((g) => g.leg === l));
  if (!open.length) return 'Nothing is waiting.';
  const names = open.map((l) => approvers.find((a) => a.leg === l)!.label.toLowerCase());
  return `Waiting for the ${names.join(' and ')} approval. There is no timeout: it waits and reminds.`;
}

/**
 * Above the agent's limit it hands over to the named role for that leg, else the owner. Never a timeout approval.
 */
export function handOverTo(approvers: ResolvedApprover[], leg: number, ownerId: number): { userId: number; fallback: boolean } {
  const human = approvers.find((a) => a.leg === leg && !a.agent && a.userId !== null);
  return human ? { userId: human.userId!, fallback: human.fallback } : { userId: ownerId, fallback: true };
}

/** Tightening a task's rules is always allowed to its author; loosening needs the permission and a reason (logged). Locks stay. */
export function checkOverride(i: { member: Member; author: boolean; loosens: boolean; reason: string; blockedByLock: boolean }): string | null {
  if (i.blockedByLock) return 'An org rule is locked: a task can make it stricter, never looser.';
  if (!i.loosens) return i.author || mayOverrideRules(i.member) ? null : 'You do not have permission to override approval rules.';
  if (!mayOverrideRules(i.member)) return 'You do not have permission to override approval rules.';
  if (!i.reason.trim()) return 'Loosening approval rules needs a reason.';
  return null;
}

/** Zero human approvals: only an owner switches it on. It never covers the never-bypass list. */
export function checkZeroHuman(role: Role): string | null {
  return can(role, 'allow_zero_human_approval') ? null : 'Only an owner can allow changes to go live without a human approval.';
}
export function zeroHumanMayBypass(files: string[]): { ok: boolean; reason?: string } {
  const s = neverBypass(files);
  return s.length ? { ok: false, reason: `Changes to ${s.join(', ')} always need a human.` } : { ok: true };
}

export interface DecisionRow { decision: string; actorAgent: boolean; reason: string; risk: number | null; taskRef: string }
/** The weekly note to the owner when zero-human approvals are on. */
export function weeklySummary(orgName: string, rows: DecisionRow[]): string {
  const agent = rows.filter((r) => r.actorAgent);
  const by = (d: string) => agent.filter((r) => r.decision === d).length;
  const lines = [`${orgName}: this week the agent approved ${by('approved') + by('bypass')} changes, handed over ${by('handed_over')} and was refused ${by('refused')}.`];
  for (const r of agent.slice(0, 20)) lines.push(`- ${r.taskRef}: ${r.decision}${r.risk != null ? ` (risk ${r.risk})` : ''}${r.reason ? `, ${r.reason}` : ''}`);
  return lines.join('\n');
}

export const summaryDue = (lastAt: Date | null, now: Date): boolean => !lastAt || now.getTime() - lastAt.getTime() >= 7 * 86_400_000;

/** The GitHub trail: until the GitHub App lands, actions run as the owner's account, so who approved goes in the commit and a PR comment. */
export function approvedByTrailers(names: string[]): string {
  const uniq = [...new Set(names.map((n) => n.replace(/[\r\n<>]/g, ' ').trim()).filter(Boolean))];
  return uniq.map((n) => `Approved-by: ${n}`).join('\n');
}
export function approvalComment(env: Environment, names: string[], agentNote = false): string {
  const who = names.length ? names.join(', ') : 'the owner';
  const verb = env === 'prod' ? 'put live' : 'put on staging';
  return `Approved by ${who}${agentNote ? ' (including the OpenPocket agent, within its limit)' : ''}. This change was ${verb} through OpenPocket.`;
}
