// Per-project settings: one typed list of keys with code defaults (plan #366, S1).
// Settings change how long or how much, never which transition exists.
// A missing or invalid stored value falls back to the code default and logs it.
// Three groups already lived elsewhere (risk limit, autopilot choices, durable train switch). They are read and
// written through this module but still stored in their old project columns, so behaviour does not change.
import { CATEGORIES, DEFAULT_AUTOPILOT, type AutopilotSettings } from './autopilot.js';

export type SettingType = 'minutes' | 'number01' | 'boolean' | 'count' | 'choice';

export interface SettingDef {
  key: string;
  type: SettingType;
  default: number | boolean | string;
  label: string;
  group: 'Deadlines' | 'Preview' | 'Risk' | 'Autopilot' | 'Deploy' | 'Notifications' | 'Sizing' | 'Approvals' | 'Agents' | 'Features' | 'Sessions';
  min?: number;
  max?: number;
  // For type 'choice': the values it may take.
  choices?: readonly string[];
  // Stored in the projects table (legacy) instead of the settings table.
  legacy?: boolean;
  // Which direction is stricter, for org locks: lower layers may move that way, never the other. Without it a lock is absolute.
  tighter?: 'lower' | 'higher';
}

const minutes = (key: string, label: string, def: number): SettingDef => ({ key, type: 'minutes', default: def, label, group: 'Deadlines', min: 1, max: 1440, tighter: 'lower' });

export const DEADLINE_KEYS = ['deadline_checks', 'deadline_preview', 'deadline_staging', 'deadline_conflict', 'deadline_queued_for_prod', 'deadline_merging', 'deadline_prod_deploy_report'] as const;

export const SETTING_DEFS: SettingDef[] = [
  minutes('deadline_checks', 'Checks may run for (minutes)', 15),
  minutes('deadline_preview', 'Preview may take (minutes)', 15),
  minutes('deadline_staging', 'Staging deploy may take (minutes)', 15),
  minutes('deadline_conflict', 'A conflict may stay open (minutes)', 10),
  minutes('deadline_queued_for_prod', 'Queued to go live may wait (minutes)', 10),
  minutes('deadline_merging', 'Merging may take (minutes)', 10),
  minutes('deadline_prod_deploy_report', 'Prod deploy may go without a report (minutes)', 10),
  { key: 'risk_limit', type: 'number01', default: DEFAULT_AUTOPILOT.riskThreshold, label: 'Risk limit (0 to 1)', group: 'Risk', min: 0, max: 1, legacy: true, tighter: 'lower' },
  { key: 'autopilot_enabled', type: 'boolean', default: DEFAULT_AUTOPILOT.enabled, label: 'Autopilot on', group: 'Autopilot', legacy: true, tighter: 'lower' },
  { key: 'autopilot_go_live', type: 'boolean', default: DEFAULT_AUTOPILOT.goLive, label: 'Autopilot sends approved docs, plans and reviews live', group: 'Autopilot', legacy: true, tighter: 'lower' },
  ...CATEGORIES.map((c): SettingDef => ({ key: `autopilot_${c}`, type: 'boolean', default: DEFAULT_AUTOPILOT.categories[c], label: `Autopilot may do: ${c}`, group: 'Autopilot', legacy: true, tighter: 'lower' })),
  // One approval: OpenPocket's. The GitHub production-environment approval is an opt-in on top (stored as projects.prod_approval).
  { key: 'github_prod_approval', type: 'boolean', default: false, label: 'Also require approval in GitHub before production deploys', group: 'Deploy', legacy: true, tighter: 'higher' },
  // OP #538: off skips deploy.yml's sync-staging job (main into staging after a prod deploy) through the repo variable
  // OPENPOCKET_STAGING_SYNC, so no runner starts. Shown on the project's Deploy tab with "Sync staging now" (stagingsync.ts).
  { key: 'staging_sync', type: 'boolean', default: true, label: 'Bring staging up to date after every prod deploy', group: 'Deploy' },
  // OP #648 (plan #645): off (default, every project) = an approved task goes straight to prod as a batch of one, in turn, the latest merge wins.
  // On = the old prod train (window, smart wait, shared batches). It is kept for a few weeks, then removed. Flipping it is refused while a batch is in flight.
  { key: 'train_enabled', type: 'boolean', default: false, label: 'Batch approved tasks on the prod train (off: each task deploys by itself)', group: 'Deploy' },
  // Lifecycle table guard (#420 R-B). Off = log mode: an unlisted state move is logged as a bug and still written. On: it is refused.
  { key: 'transitions_enforce', type: 'boolean', default: false, label: 'Refuse state moves the lifecycle table does not list', group: 'Deploy', tighter: 'higher' },
  // Per user: a project belongs to one user, so this is that user's choice.
  // Task sizing (#424): when a plan becomes tasks, effort against the fixed per-task overhead decides what is recommended.
  { key: 'review_strict', type: 'boolean', default: false, label: 'Strict review: recommend small tasks (off = convenient: one big task or milestones)', group: 'Sizing' },
  { key: 'sizing_min_chain', type: 'count', default: 3, label: 'Tasks that must run one after another before bigger tasks are recommended', group: 'Sizing', min: 2, max: 50 },
  { key: 'sizing_low_effort', type: 'count', default: 35, label: 'Effort score (0 to 100) at or under which a task counts as small', group: 'Sizing', min: 1, max: 100 },
  { key: 'sizing_min_low', type: 'count', default: 3, label: 'Small tasks in a chain that make merging worth recommending', group: 'Sizing', min: 2, max: 50 },
  { key: 'sizing_max_big_steps', type: 'count', default: 25, label: 'Most steps in one big task', group: 'Sizing', min: 2, max: 100 },
  { key: 'sizing_milestone_min', type: 'count', default: 4, label: 'Fewest steps in a milestone', group: 'Sizing', min: 1, max: 50 },
  { key: 'sizing_milestone_max', type: 'count', default: 8, label: 'Most steps in a milestone', group: 'Sizing', min: 2, max: 50 },
  // OP #536: coding runs use Sonnet unless the project (or the machine, on the Machines page) picks Opus. Opus uses a
  // subscription's limits several times faster, so it is never the default.
  { key: 'run_on_opus', type: 'boolean', default: false, label: 'Run coding sessions on Claude Opus (off = Sonnet; Opus uses subscription limits much faster)', group: 'Sizing', tighter: 'lower' },
  { key: 'big_max_minutes', type: 'count', default: 300, label: 'Safety cap for one big run (minutes, under the 6-hour job limit)', group: 'Sizing', min: 30, max: 340 },
  // OP #719 (plan #701 part 4): hard cancel of a coding run. Stopping leaves the task Paused (resumable), never failed.
  { key: 'run_warn_minutes', type: 'count', default: 15, label: 'Tell me when a coding run has gone on this long (minutes)', group: 'Sizing', min: 1, max: 340, tighter: 'lower' },
  { key: 'run_stop_minutes', type: 'count', default: 30, label: 'Stop a coding run after this long (minutes; big tasks use their own cap)', group: 'Sizing', min: 5, max: 340, tighter: 'lower' },
  { key: 'run_quiet_minutes', type: 'count', default: 10, label: 'Stop a coding run that reports no progress for this long (minutes)', group: 'Sizing', min: 2, max: 120, tighter: 'lower' },
  // Approvals (#439). Self-approval is allowed unless a layer turns these on; an org lock keeps projects from turning them off.
  { key: 'approval_four_eyes', type: 'boolean', default: false, label: 'Four eyes: someone else must approve (needs 2 or more approvers)', group: 'Approvals', tighter: 'higher' },
  { key: 'approval_no_self', type: 'boolean', default: false, label: 'Nobody approves a change they started', group: 'Approvals', tighter: 'higher' },
  { key: 'approval_staging_legs', type: 'count', default: 1, label: 'Approval legs a change needs before staging', group: 'Approvals', min: 1, max: 3, tighter: 'higher' },
  { key: 'approval_prod_legs', type: 'count', default: 1, label: 'Approval legs a change needs before it goes live', group: 'Approvals', min: 1, max: 3, tighter: 'higher' },
  // Org policy (#497): the org enforces it (a locked org row) or lets project admins decide. Lower = tighter: guests off is the strict choice.
  { key: 'allow_guests', type: 'boolean', default: true, label: 'Guests may be added to projects', group: 'Approvals', tighter: 'lower' },
  // OP #541 (plan #475): how many versions of this project a preview host keeps running. Users may raise it; the machine's cap still applies.
  { key: 'preview_warm_slots', type: 'count', default: 3, label: 'Preview versions kept running on the preview host', group: 'Preview', min: 1, max: 20 },
  // OP #555 (plan #554 part 1, features.ts): groups of tasks that ship together. Off = today's flow, nothing changes.
  { key: 'use_staging', type: 'boolean', default: false, label: 'Use a staging branch: features go to staging first, then to production', group: 'Features' },
  { key: 'require_qa', type: 'boolean', default: false, label: 'Require QA approval on staging before production (needs staging)', group: 'Features' },
  { key: 'checks_mode', type: 'choice', default: 'full', choices: ['full', 'cheap', 'none'], label: 'Checks between rounds: full, cheap (typecheck, lint, changed tests) or none', group: 'Features' },
  // OP #723 (plan #710 part 4, checkplan.ts): a small change gets the light checks (typecheck, tests of what changed, build) on its pull request. The full run still happens on main.
  { key: 'checks_by_size', type: 'boolean', default: true, label: 'Small changes get light checks on the pull request', group: 'Features', tighter: 'lower' },
  { key: 'checks_small_files', type: 'count', default: 5, label: 'A change is small up to this many files', group: 'Features', min: 1, max: 50, tighter: 'lower' },
  { key: 'checks_small_lines', type: 'count', default: 150, label: 'A change is small up to this many changed lines', group: 'Features', min: 1, max: 5000, tighter: 'lower' },
  // OP #638 (plan #633 part 3): how often the full test suite runs on main. The nightly workflow reads it. Default nightly.
  { key: 'full_test_frequency', type: 'choice', default: 'nightly', choices: ['every_deploy', 'every_feature_deploy', 'nightly'], label: 'Full test suite on main: every deploy, every feature deploy, or once a day in the evening', group: 'Deploy' },
  // OP #721 (plan #710 part 2, featuresession.ts): a feature's session on an owner's machine is compacted at the soft size and replaced at the hard size (context tokens). Guesses, tuned from run_usage later.
  { key: 'session_soft_tokens', type: 'count', default: 120000, label: 'Feature session: compact above this many context tokens', group: 'Sessions', min: 10000, max: 1000000 },
  { key: 'session_hard_tokens', type: 'count', default: 170000, label: 'Feature session: start a fresh one above this many context tokens', group: 'Sessions', min: 10000, max: 1000000 },
  { key: 'notify_live', type: 'boolean', default: false, label: 'Tell me when it goes live', group: 'Notifications' },
  // Coding agent (OP #535, coder.ts). Which agent does a round; a task can override it. Grok needs XAI_API_KEY on the server.
  { key: 'coder_small_to_grok', type: 'boolean', default: true, label: 'Small rounds on Grok, large builds and planning on Claude', group: 'Agents' },
  { key: 'coder_grok_default', type: 'boolean', default: false, label: 'Grok is the default agent (when the rule above is off)', group: 'Agents' },
];

export type SettingValue = number | boolean | string;
export type Settings = Record<string, SettingValue>;

const DEFS = new Map(SETTING_DEFS.map((d) => [d.key, d]));
export const getDef = (key: string): SettingDef | undefined => DEFS.get(key);

export function defaultSettings(): Settings {
  return Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d.default]));
}

// The value if it is valid for the key, otherwise undefined.
export function parseSetting(key: string, raw: unknown): SettingValue | undefined {
  const d = DEFS.get(key);
  if (!d) return undefined;
  if (d.type === 'boolean') return typeof raw === 'boolean' ? raw : undefined;
  if (d.type === 'choice') return typeof raw === 'string' && d.choices!.includes(raw) ? raw : undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  if (d.type === 'minutes' || d.type === 'count') return Number.isInteger(raw) && raw >= d.min! && raw <= d.max! ? raw : undefined;
  return raw >= d.min! && raw <= d.max! ? Math.round(raw * 100) / 100 : undefined;
}

type Log = (msg: string) => void;

// Stored values (table rows and legacy columns) over the code defaults; anything invalid is logged and ignored.
export function resolveSettings(stored: Record<string, unknown>, log: Log = (m) => console.warn(m)): Settings {
  const out = defaultSettings();
  for (const [key, raw] of Object.entries(stored)) {
    if (raw === undefined || raw === null) continue;
    const v = parseSetting(key, raw);
    if (v === undefined) log(`setting ${key}: invalid value ${JSON.stringify(raw)}, using the default`);
    else out[key] = v;
  }
  return out;
}

// What the legacy project columns hold, as setting values.
export function legacyValues(p: { autopilot: AutopilotSettings; prodApproval?: string }): Record<string, unknown> {
  const v: Record<string, unknown> = {
    risk_limit: p.autopilot.riskThreshold,
    autopilot_enabled: p.autopilot.enabled,
    autopilot_go_live: p.autopilot.goLive,
  };
  if (p.prodApproval) v.github_prod_approval = p.prodApproval === 'github_approval';
  for (const c of CATEGORIES) v[`autopilot_${c}`] = p.autopilot.categories[c];
  return v;
}

// Back into the legacy shapes, so existing code keeps reading what it always read.
export function autopilotFrom(s: Settings): AutopilotSettings {
  const categories = { ...DEFAULT_AUTOPILOT.categories };
  for (const c of CATEGORIES) categories[c] = s[`autopilot_${c}`] as boolean;
  return { enabled: s.autopilot_enabled as boolean, riskThreshold: s.risk_limit as number, categories, goLive: s.autopilot_go_live as boolean };
}

// Deadline in milliseconds for a deadline key.
export const deadlineMs = (s: Settings, key: (typeof DEADLINE_KEYS)[number]): number => (s[key] as number) * 60_000;
