import { idRef } from './taskref.js';
// "Do it": a step only the owner can do (owner access, a secret
// only he can set). Pure helpers: reading the marker an app's pipeline
// prints, and writing the prompt he pastes into Claude Code.

export interface Manual {
  // Why the pipeline can't go on, one sentence.
  reason: string;
  // The exact thing to do by hand.
  action: string;
  commands: string[];
  // Things to have in place first (gcloud login, project...). Optional for older rows.
  prerequisites?: string[];
  // How to tell it worked.
  verify: string;
  // Tail of the failing log.
  excerpt: string;
  // 'agent': declared by a coding session (or a missing secret), no deploy to re-run.
  env: 'staging' | 'prod' | 'agent';
  // Agent-declared steps, in order.
  steps?: string[];
  // Secrets/inputs that are missing, upper-case names.
  secrets?: string[];
  runUrl: string;
  at: string;
  // A split-out task made only for a step that did not block the merge (autopilot, `OpenPocket-Later:`):
  // Done closes it, there is no deploy or session to re-run. `from` is the task it was split from.
  standalone?: boolean;
  from?: number;
  // The log was read once for "Owner, once per project:" commands (older tasks).
  cmdTried?: boolean;
}

import { MANUAL_MARKERS, NAME } from './legacy.js';

export const MARKER = '::openpocket-manual::';

export type ManualReport = Partial<Pick<Manual, 'reason' | 'action' | 'commands' | 'prerequisites' | 'verify'>>;

const str = (v: unknown, max: number): string =>
  (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x: string) => x.trim()).filter(Boolean).join('\n') : typeof v === 'string' ? v : '').trim().slice(0, max);

// The last `::openpocket-manual::` line of a log. Either JSON
// ({"reason","action","commands":[],"verify"}) or plain text, which is the reason.
export function parseMarker(log: string): ManualReport | null {
  const hit = (l: string) => MANUAL_MARKERS.find((m) => l.includes(m));
  const line = log.split('\n').reverse().find((l) => hit(l));
  if (!line) return null;
  const marker = hit(line)!;
  const rest = line.slice(line.indexOf(marker) + marker.length).trim();
  if (!rest) return null;
  if (rest.startsWith('{')) {
    try {
      const j = JSON.parse(rest) as Record<string, unknown>;
      const commands = typeof j.commands === 'string' ? [str(j.commands, 500)].filter(Boolean) : Array.isArray(j.commands) ? j.commands.map((c) => str(c, 500)).filter(Boolean).slice(0, 20) : [];
      const prerequisites = typeof j.prerequisites === 'string' ? [str(j.prerequisites, 300)].filter(Boolean) : Array.isArray(j.prerequisites) ? j.prerequisites.map((c) => str(c, 300)).filter(Boolean).slice(0, 10) : [];
      const reason = str(j.reason, 500);
      if (reason) return { reason, action: str(j.action, 1000), commands, ...(prerequisites.length ? { prerequisites } : {}), verify: str(j.verify, 500) };
    } catch {
      /* plain text below */
    }
  }
  return { reason: rest.slice(0, 500) };
}

// The commands under an "Owner, once per project:" heading in a log: the
// following lines that look like shell commands, until the first that doesn't.
export function ownerCommands(log: string): string[] {
  const lines = log.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/^##\[\w+\]/, '').trim());
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/owner,? once per project\s*:?/i.test(lines[i]!)) continue;
    const inline = lines[i]!.replace(/^.*owner,? once per project\s*:?/i, '').trim();
    const cmds: string[] = [];
    if (inline) cmds.push(inline);
    for (let j = i + 1; j < lines.length && j < i + 25; j++) {
      const l = lines[j]!.replace(/^[$>]\s+/, '').replace(/\s*\\$/, (m) => m);
      if (!l) { if (cmds.length) break; else continue; }
      if (/^(gcloud|gsutil|gh|bq|firebase|npm|npx|neonctl|psql|export|\.\/|bash|sh|git|curl)\b|^--/.test(l) || (cmds.length && /\\$/.test(cmds.at(-1)!))) cmds.push(l);
      else break;
    }
    // Join backslash continuations into one command.
    let cur = '';
    for (const c of cmds) {
      cur = cur ? `${cur}\n  ${c}` : c;
      if (!/\\$/.test(c)) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
  }
  return [...new Set(out)].slice(0, 20).map((c) => c.slice(0, 500));
}

// `OpenPocket-Manual: <step>` lines (in order) and `OpenPocket-Secret: NAME` lines in a session's
// final answer. The first Manual line is the reason; null when neither is present.
export function parseAgentManual(finalAnswer: string | null | undefined): { reason: string; steps: string[]; secrets: string[] } | null {
  const text = finalAnswer ?? '';
  const lines = (kind: string) => [...text.matchAll(new RegExp(`^\\s*${NAME}-${kind}:\\s*(.+?)\\s*$`, 'gim'))].map((m) => m[1]!.replace(/\s+/g, ' '));
  const steps = lines('Manual').map((x) => x.slice(0, 300)).slice(0, 10);
  const secrets = [...new Set(lines('Secret').flatMap((x) => x.match(/[A-Z][A-Z0-9_]{2,}/g) ?? []))].slice(0, 10);
  if (!steps.length && !secrets.length) return null;
  const reason = secrets.length ? `Missing ${secrets.length > 1 ? 'secrets' : 'secret'}: ${secrets.join(', ')}.` : steps[0]!;
  return { reason, steps, secrets };
}

// Names of secrets/inputs a workflow log says are missing or empty.
export function detectMissingSecrets(log: string | null | undefined): string[] {
  const out = new Set<string>();
  const text = log ?? '';
  const NAMEX = '([A-Z][A-Z0-9_]{2,})';
  const pats = [
    new RegExp(`Context access might be invalid:\\s*${NAMEX}`, 'g'),
    new RegExp(`Input required and not supplied:\\s*${NAMEX}`, 'g'),
    new RegExp(`secrets?\\.${NAMEX}\\b[^\\n]{0,40}(?:is empty|not set|missing)`, 'gi'),
    new RegExp(`\\b${NAMEX}\\b[^\\n]{0,30}\\b(?:secret|variable)\\b[^\\n]{0,30}(?:is |was )?(?:not set|missing|empty|not found)`, 'g'),
    new RegExp(`(?:missing|no|empty)\\s+(?:repo(?:sitory)?\\s+)?(?:secret|variable)s?:?\\s*\`?${NAMEX}`, 'gi'),
    new RegExp(`\\b${NAMEX}\\b\\s+(?:is|are)\\s+(?:not set|not defined|missing|empty)\\b`, 'g'),
  ];
  for (const re of pats) for (const m of text.matchAll(re)) {
    const n = m[1]!.toUpperCase();
    if (n === 'GITHUB_TOKEN' || /^(NOT|THE|AND)$/.test(n)) continue;
    out.add(n);
  }
  return [...out].slice(0, 10);
}

// A manual item for secrets (agent-declared or found in a log) and/or agent steps.
export function buildAgentManual(
  i: { reason?: string; steps?: string[]; secrets?: string[]; repo?: string; log?: string; runUrl?: string; at?: string },
): Manual {
  const secrets = i.secrets ?? [];
  const where = i.repo ? ` in ${i.repo}` : '';
  const reason = (i.reason ?? '').trim() || (secrets.length ? `Missing ${secrets.length > 1 ? 'secrets' : 'secret'}: ${secrets.join(', ')}.` : 'A step is left that only you can do.');
  const steps = (i.steps ?? []).length
    ? i.steps!
    : secrets.map((s) => `Add the repository secret ${s}${where} (Settings, Secrets and variables, Actions), then tap Done.`);
  return {
    reason,
    action: secrets.length ? `Add ${secrets.join(', ')}${where}.` : steps[0] ?? reason,
    commands: steps.flatMap((x) => [...x.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)),
    steps,
    ...(secrets.length ? { secrets } : {}),
    verify: secrets.length ? 'the preview deploy runs and reports a link.' : '',
    excerpt: (i.log ?? '').split('\n').filter((l) => l.trim()).slice(-15).join('\n').slice(-1500),
    env: 'agent',
    runUrl: i.runUrl ?? '',
    at: i.at ?? new Date().toISOString(),
  };
}

export interface Blocker { project: string; secrets: string[]; taskIds: number[]; text: string }

// One item per project and set of missing secrets, listing the tasks it blocks.
// `blocked` are tasks of the same project with no preview that have no manual item themselves.
export function groupBlockers(tasks: { id: number; project: string; projectId: number; manual: { secrets?: string[] } | null; blocked?: boolean }[]): Blocker[] {
  const by = new Map<string, Blocker & { pid: number }>();
  for (const t of tasks) {
    const secrets = t.manual?.secrets ?? [];
    if (!secrets.length) continue;
    const key = `${t.projectId}:${[...secrets].sort().join(',')}`;
    const b = by.get(key) ?? { project: t.project, secrets: [...secrets].sort(), taskIds: [], text: '', pid: t.projectId };
    b.taskIds.push(t.id);
    by.set(key, b);
  }
  for (const b of by.values()) {
    for (const t of tasks) if (t.projectId === b.pid && t.blocked && !t.manual && !b.taskIds.includes(t.id)) b.taskIds.push(t.id);
    b.taskIds.sort((a, c) => a - c);
    b.text = `${b.project} previews blocked: add ${b.secrets.join(', ')}, affects ${b.taskIds.join(', ')}`;
  }
  return [...by.values()].map(({ pid: _p, ...b }) => b);
}

export function buildManual(
  report: ManualReport,
  ctx: { env: 'staging' | 'prod'; runUrl: string; log?: string; at?: string },
): Manual {
  const reason = (report.reason ?? '').trim() || 'The pipeline needs a step only you can do.';
  return {
    reason,
    action: (report.action ?? '').trim() || reason,
    commands: report.commands ?? [],
    prerequisites: report.prerequisites ?? [],
    verify: (report.verify ?? '').trim(),
    excerpt: (ctx.log ?? '').split('\n').filter((l) => l.trim()).slice(-15).join('\n').slice(-1500),
    env: ctx.env,
    runUrl: ctx.runUrl,
    at: ctx.at ?? new Date().toISOString(),
  };
}

export interface PromptTask {
  id: number;
  title: string;
  branch: string;
  prUrl: string | null;
  projectName: string;
  repo: string; // owner/name
}

export interface ManualGuide {
  // One line: what is needed.
  summary: string;
  // Which VS Code workspace to open.
  workspace: { name: string; repo: string; text: string };
  // The branch to be on, with the commands to get there.
  branch: { name: string; commands: string[]; text: string };
  // Things to set up first; each line is a command or a sentence.
  prerequisites: { items: string[]; text: string };
  // The exact text to paste into Claude Code.
  prompt: string;
  // How to tell it worked.
  verify: string;
}

const needsGcloud = (m: Manual): boolean => /gcloud|\bGCP\b|google cloud|\bIAM\b|storage\.buckets|roles\//i.test([m.reason, m.action, m.excerpt, ...m.commands].join('\n'));

// The GCP project id when the text names one ("project example-project-123").
function gcpProject(m: Manual): string | null {
  const hit = [m.reason, m.action, ...m.commands].join('\n').match(/\bprojects?[\s=:/]+`?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?/i);
  return hit?.[1] ?? null;
}

export function prerequisitesFor(m: Manual): string[] {
  const given = m.prerequisites ?? [];
  if (given.length || !needsGcloud(m)) return given;
  const id = gcpProject(m);
  return ['gcloud auth login', id ? `gcloud config set project ${id}` : 'gcloud config set project <the GCP project id>'];
}

export function workspaceName(projectName: string): string {
  return `${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')} workspace`;
}

// The first sentence of the action (or the reason), short enough for a phone.
export function oneLineSummary(m: Manual): string {
  const t = (m.action || m.reason).replace(/\s+/g, ' ').trim();
  const first = /^.*?[.!?](?=\s|$)/.exec(t)?.[0] ?? t;
  return first.length > 140 ? `${first.slice(0, 137).trimEnd()}...` : first;
}

// The parts the owner follows, in order: workspace, branch, prerequisites, prompt.
export function buildGuide(t: PromptTask, m: Manual): ManualGuide {
  const name = workspaceName(t.projectName);
  const ws = `Open your ${name} (${t.repo}) in VS Code.`;
  const commands = ['git fetch', `git checkout ${t.branch}`, 'git pull', 'npm install'];
  const branch = `Be on branch ${t.branch}, not main: the step may only exist there. Run:\n${commands.join('\n')}\n(npm install only matters if packages changed; it is safe either way.)`;
  const items = prerequisitesFor(m);
  const pre = items.length ? `Before you start:\n${items.join('\n')}` : 'Nothing to set up first.';
  return {
    summary: oneLineSummary(m),
    workspace: { name, repo: t.repo, text: ws },
    branch: { name: t.branch, commands, text: branch },
    prerequisites: { items, text: pre },
    prompt: buildPrompt(t, m),
    verify: m.verify || 'the step that failed succeeds when run again.',
  };
}

// Self-contained: pasted into Claude Code in the repo's VS Code workspace.
export function buildPrompt(t: PromptTask, m: Manual): string {
  const where = m.env === 'prod' ? 'production' : 'staging';
  const lines = m.env === 'agent' ? [
    `I need your help with a manual step for ${t.projectName} (${t.repo}), task ${idRef(t.id)} ${t.title}.`,
    `Pull request: ${t.prUrl ?? 'none'}`,
    '',
    m.reason,
    '',
    'Steps:',
    ...(m.steps ?? []).map((x, i) => `${i + 1}. ${x}`),
    '',
    `How to check it worked: ${m.verify || 'the step is done.'}`,
    'Show me every command before you run it. Do not change production data or code beyond this step.',
  ] : [
    `I need your help with a manual step for ${t.projectName} (${t.repo}). OpenPocket's ${where} deploy stopped because it needs someone with owner access.`,
    '',
    `Workspace: ${workspaceName(t.projectName)} (${t.repo})`,
    `Branch: ${t.branch}. Before anything else check \`git branch --show-current\`; if it is not ${t.branch}, run \`git fetch && git checkout ${t.branch}\` (and \`npm install\` if packages changed).`,
    `Task: ${idRef(t.id)} ${t.title}`,
    `Pull request: ${t.prUrl ?? 'none'}`,
    `Failed deploy run: ${m.runUrl}`,
    '',
    'What failed and why:',
    m.reason,
    ...(m.excerpt ? ['', 'Log excerpt:', '```', m.excerpt, '```'] : []),
    '',
    ...(prerequisitesFor(m).length ? ['Prerequisites (check these are done, ask me if not):', ...prerequisitesFor(m).map((x) => `- ${x}`), ''] : ['Prerequisites: none.', '']),
    'The action needed (I am the owner and am at this computer):',
    m.action,
    '',
    m.commands.length
      ? ['Commands to run (show me each one and run it only after I agree):', '```', ...m.commands, '```'].join('\n')
      : 'No commands were given. Work out the smallest change from the log and the repo, and show me before running anything.',
    '',
    `How to check it worked: ${m.verify || 'the step that failed succeeds when run again.'}`,
    '',
    `Afterwards, re-run the ${where} deploy of ${t.repo}: use \`gh workflow run deploy.yml --ref ${m.env === 'prod' ? 'main' : 'staging'}\` (or "Re-run failed jobs" on the run above) and tell me when it is green.`,
    'Do not change production data or code beyond this step.',
  ];
  return lines.join('\n');
}

// Added to every app's CLAUDE.md by onboarding.
export const MANUAL_RULES = `## Steps only the owner can do

OpenPocket has a stage "Do it" for failures that no coding
session can fix. When a script or pipeline step fails because it needs owner
or human action (permission denied, a missing IAM role, a secret only the
owner can set, a one-time owner-only setup script), print one line before it
exits, so OpenPocket doesn't offer "Send back to fix" for it:

\`::openpocket-manual::{"reason":"...","action":"...","commands":["..."],"verify":"..."}\`

- \`reason\`: why it stopped, one plain sentence ("the deploy account lacks storage.buckets.create").
- \`action\`: the exact thing to do, who must do it and where.
- \`commands\`: what to run, in order (empty if it is a console step).
- \`prerequisites\` (optional): what must be set up first, e.g. \`gcloud auth login\`
  and \`gcloud config set project <id>\` for a GCP step.
- \`verify\`: how to tell it worked.

Text fields (\`reason\`, \`action\`, \`verify\`) and lists (\`commands\`,
\`prerequisites\`) each accept either a string or an array of strings; arrays
are shown one item per line.

Never write a vague "run X as owner" in a pull request or a summary. If a task
can't continue without the owner doing something by hand, use this marker (or the
\`manual\` field of the deploy report) so OpenPocket shows the full request: the
workspace to open, the branch to be on, the prerequisites and a prompt for
Claude Code. Say in \`action\` on which branch the script lives.

The deploy report works the same way. In the step "Tell OpenPocket how the deploy
went", POST to \`$OPENPOCKET_URL/hooks/deploy\` with the bearer secret:

\`\`\`json
{"repo":"owner/name","env":"staging","sha":"<commit>","branch":"<branch>","outcome":"needs_manual",
 "runUrl":"<run page>","manual":{"reason":"...","action":"...","commands":["..."],"verify":"..."}}
\`\`\`

- \`outcome\` is \`deployed\`, \`failed\` or \`needs_manual\` (an owner step; send \`manual\` with it).
- \`env\` is \`staging\` or \`prod\`; for a PR preview send \`preview\` and the \`branch\`.
- \`plan\`, \`planHash\`, \`manual\` and \`log\` may be left out or null. Too-long text is cut.
- A rejected report answers 400 with the bad fields named.

A coding session that finishes with something only the owner can do (add a secret,
run a one-time script) lists it in its final answer, one per line, so the task
shows under "Do it" until the owner taps Done:

\`OpenPocket-Manual: <one short step, commands in backticks>\`
\`OpenPocket-Secret: <NAME of a repo secret that is missing>\`

Only list steps the merge and deploy need. Do not ask for a step merging does not need (trying it on a
device, a job for a server that is not live yet): put it in the pull request description instead.

Every step you list blocks the task until the owner taps Done.

Plain text after the marker works too and becomes the reason. Use it only
for steps a person must do by hand, never for ordinary errors or test
failures. The deploy pipeline sends the log with its report to OpenPocket.`;

// Round briefs that mark the owner's "Done" and the re-run that followed it.
export const DONE_BRIEF = 'Manual step done';
export const RERUN_BRIEF = 'Re-ran after a manual step';

// A task still stuck in "Do it" although the owner already tapped Done (the old Done cleared
// `manual` but left the owner-action failure, so the task came straight back). True once per task: the
// automatic re-run is itself recorded, so a later, real owner failure is not retried again and again.
export function stuckAfterDone(
  t: { state: string; manual: unknown; failure: { category: string } | null; prodState?: string | null },
  rounds: { brief: string }[],
): boolean {
  if (t.manual || t.failure?.category !== 'owner') return false;
  if (['closed', 'merged', 'backlog', 'awaiting'].includes(t.state) || t.prodState === 'live') return false;
  if (!rounds.some((r) => r.brief.startsWith(DONE_BRIEF))) return false;
  return !rounds.some((r) => r.brief.startsWith(RERUN_BRIEF));
}
