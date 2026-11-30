// How OpenPocket's task number shows up on GitHub: PR titles, commit subjects and
// workflow run names. Pure, so it is tested without GitHub.

import { NAME } from './legacy.js';

// Both the current and the pre-rename prefix are recognised, so a title is never doubled.
const PREFIXED = new RegExp(`^\\s*${NAME}\\s*#\\d+(?:\\s*,\\s*#?\\d+)*\\s*:\\s*`, 'i');

// "OpenPocket #29: Title". Never doubled: an existing prefix is replaced.
export function prefixTitle(taskId: number, title: string): string {
  const bare = title.replace(PREFIXED, '').trim();
  return `OpenPocket #${taskId}: ${bare}`;
}

// The subject of a merge into main. A batch lists every task number
// ("OpenPocket #29, #30, #34: ..."), which is what the push run on main shows.
export function mergeSubject(taskIds: number[], title: string, prNumber: number): string {
  const bare = title.replace(PREFIXED, '').trim();
  const ids = taskIds.map((i) => `#${i}`).join(', ');
  return `OpenPocket ${ids}: ${bare} (#${prNumber})`;
}

// Does this run or PR title belong to the task? ("OpenPocket #12: ...", or the old prefix.)
export const titleIsTask = (title: string, taskId: number): boolean => new RegExp(`^\\s*${NAME}\\s*#${taskId}\\s*:`, 'i').test(title);

export const hasTaskPrefix = (title: string): boolean => PREFIXED.test(title);

// The run-name expression for the deploy workflows (OpenPocket's own and the app
// template). It uses the PR title on pull requests and the commit message on
// pushes, and falls back to the default name when there is no task number.
export function deployRunName(): string {
  const pr = 'github.event.pull_request.title';
  const msg = 'github.event.head_commit.message';
  const kind = `github.ref_name == 'main' && 'Deploy prod' || github.ref_name == 'staging' && 'Deploy staging' || 'Deploy'`;
  return (
    `\${{ github.event_name == 'pull_request' && contains(${pr}, 'OpenPocket #') && format('{0} · {1}', github.event.action == 'closed' && 'Cleanup' || 'Preview', ${pr}) ` +
    `|| github.event_name == 'push' && contains(${msg}, 'OpenPocket #') && format('{0} · {1}', ${kind}, ${msg}) ` +
    `|| github.event_name == 'pull_request' && ${pr} ` +
    `|| github.event_name == 'push' && ${msg} ` +
    `|| github.workflow }}`
  );
}

// Adds run-name to an app's existing deploy.yml when it has none, right
// after the top-level `name:` line. Null when nothing needs to change (an
// app's own run-name is left alone).
export function withRunName(workflow: string, runName = deployRunName()): string | null {
  if (/^run-name:/m.test(workflow)) return null;
  const next = workflow.replace(/^(name:.*)$/m, (line) => `${line}\nrun-name: "${runName}"`);
  return next === workflow ? null : next;
}
