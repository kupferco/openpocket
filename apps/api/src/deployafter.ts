import { idRef } from './taskref.js';
import { refOrId } from './taskref.js';
// "Deploy after": an approved prod deploy that waits for other tasks to be Live in production,
// then goes by itself. Pure, so the service, the card and the tests agree.
import type { Kind } from './kind.js';
import { GATES, isHeavy, inProdDeployState } from './gates.js';

// Stored on the task (tasks.deploy_after) while it sits in Awaiting. The approval (code or the board's
// own confirm) was given up front; `prevState` is where the task goes back to when it is cancelled or bounced.
export type AfterCriterion = 'after_merged' | 'after_in_feature' | 'after_live';
export const afterVerb = (c: AfterCriterion | undefined): string => (c === 'after_in_feature' ? 'was merged into the feature' : c === 'after_merged' ? 'was merged' : 'went live');
export const afterWord = (c: AfterCriterion | undefined): string => (c === 'after_in_feature' ? 'in the feature' : c === 'after_merged' ? 'merged' : 'live');

export interface DeployAfter {
  ids: number[];
  // What the ids must be: merged into main, or Live in production (default).
  criterion?: AfterCriterion;
  // Ids among `ids` that only need to be merged while the rest need Live (a mix chosen per task).
  mergedIds?: number[];
  force: boolean;
  prevState: string;
  at: string;
  // The PR head the approval was given for; a different one (not our own merge of main) asks again.
  headSha?: string | null;
  // Queued by OpenPocket because another deploy that must run alone was in progress, not chosen by the owner.
  auto?: boolean;
}

// States a task can be asked to "Deploy after" from: it has an open PR and nothing is running on it.
export const DEPLOY_AFTER_STATES = GATES.deployAfterFrom;

export interface BlockerView {
  id: number;
  state: string;
  prodState?: string | null;
  archived?: boolean;
  // A follow-up or retry is running or queued on it, so a failure is being fixed.
  fixing?: boolean;
  // Merged into its feature's branch (release_tasks 'in_feature').
  inFeature?: boolean;
}

export type AfterResult = { kind: 'met' } | { kind: 'waiting' } | { kind: 'blocked'; why: string };

// Live = merged and the prod deploy succeeded. Anything that can no longer become Live (closed, failed,
// bounced back from prod, archived without being live) cancels the delayed deploy.
export function checkAfter(id: number, b: BlockerView | null, criterion: AfterCriterion = 'after_live'): AfterResult {
  if (!b) return { kind: 'blocked', why: `${idRef(id)} no longer exists` };
  if (b.state === 'merged' && b.prodState === 'live') return { kind: 'met' };
  // after_merged: its pull request is in main; the production deploy is not waited for.
  if (criterion === 'after_merged' && (b.state === 'merged' || b.inFeature)) return { kind: 'met' };
  // after_in_feature: its pull request is merged into the feature branch (or already past that).
  if (criterion === 'after_in_feature' && (b.state === 'merged' || b.inFeature)) return { kind: 'met' };
  if (b.state === 'closed') return { kind: 'blocked', why: `${idRef(id)} was closed` };
  if (b.state === 'no_changes') return { kind: 'blocked', why: `${idRef(id)} made no changes` };
  if (b.state === 'failed' && !b.fixing) return { kind: 'blocked', why: `${idRef(id)} failed` };
  if (b.state === 'prod_skipped') return { kind: 'blocked', why: `${idRef(id)} bounced back from prod` };
  if (criterion === 'after_live' && b.state === 'merged' && b.prodState === 'failed' && !b.fixing) return { kind: 'blocked', why: `the production deploy of ${idRef(id)} failed` };
  if (b.archived) return { kind: 'blocked', why: `${idRef(id)} was archived` };
  return { kind: 'waiting' };
}

// What one id has to be: merged if it is in `mergedIds`, else the general criterion.
export const criterionOf = (id: number, criterion: AfterCriterion = 'after_live', mergedIds: number[] = []): AfterCriterion => (mergedIds.includes(id) ? 'after_merged' : criterion);

// Splits the tool's two lists into what is stored: `after` ids wait for the `criterion` (default Live),
// `afterMerged` ids only for the merge. An id in both waits for the stricter one (Live, unless criterion says merged).
export function splitAfter(after: number[], afterMerged: number[], criterion: AfterCriterion = 'after_live'): { ids: number[]; merged: number[] } {
  const ids = [...new Set([...after, ...afterMerged])].sort((a, b) => a - b);
  const merged = ids.filter((id) => (after.includes(id) ? criterion === 'after_merged' : true));
  return { ids, merged };
}

export function checkAll(ids: number[], views: (BlockerView | null)[], criterion: AfterCriterion = 'after_live', mergedIds: number[] = []): AfterResult {
  const rs = ids.map((id, i) => checkAfter(id, views[i] ?? null, criterionOf(id, criterion, mergedIds)));
  const bad = rs.flatMap((r) => (r.kind === 'blocked' ? [r.why] : []));
  if (bad.length) return { kind: 'blocked', why: bad.join('; ') };
  return rs.every((r) => r.kind === 'met') ? { kind: 'met' } : { kind: 'waiting' };
}

export const idsText = (ids: number[]): string => ids.map((i) => `${idRef(i)}`).join(', ');

// "Deploys after #271" / "Deploys after #271, #272"
export const deployAfterLine = (ids: number[], criterion?: AfterCriterion, mergedIds: number[] = []): string =>
  mergedIds.length && mergedIds.length < ids.length
    ? `Deploys after ${idsText(ids.filter((i) => !mergedIds.includes(i)))} is live and ${idsText(mergedIds)} is merged`
    : `Deploys after ${idsText(ids)}${criterion === 'after_in_feature' ? ' is merged into the feature' : criterion === 'after_merged' || (mergedIds.length && mergedIds.length === ids.length) ? ' is merged' : ''}`;

// The note when the delayed deploy is dropped: plain, with what to do.
export const bouncedNote = (why: string): string => `Not deployed: ${why}. Check it, then deploy again.`;

export interface Peer { id: number; state: string; prodState?: string | null; kind: Kind | null; kindAlso: Kind[]; archived?: boolean }

// A deploy of another task is in progress: queued for the prod batch, or merged and not yet Live (and not failed).
export const inProdDeploy = (p: Peer): boolean =>
  !p.archived && inProdDeployState(p.state, p.prodState);

// Database and workflow deploys go one at a time: the tasks of that kind whose deploy is in progress, which a
// new such deploy has to wait for. Empty when this one may go now.
// `fromRows`: the ids of tasks the prod train rows say are in a deploy (durable projects). Then the rows are the
// authority, not the task states.
export function heavyDeployBlockers(me: { id: number; kind: Kind | null; kindAlso: Kind[] }, peers: Peer[], fromRows?: Set<number>): number[] {
  if (!me.kind || !isHeavy({ kind: me.kind, kindAlso: me.kindAlso })) return [];
  return peers
    .filter((p) => p.id !== me.id && p.kind && isHeavy({ kind: p.kind, kindAlso: p.kindAlso }) && (fromRows ? fromRows.has(p.id) && !p.archived : inProdDeploy(p)))
    .map((p) => p.id)
    .sort((a, b) => a - b);
}

// Why a task can't be asked to deploy after others, or null.
export function cannotDeployAfter(t: { id: number; state: string; runActive: boolean; prNumber: number | null }, ids: number[]): string | null {
  if (!ids.length) return 'Say which tasks it should deploy after.';
  if (ids.includes(t.id)) return `${refOrId(t)} can't deploy after itself.`;
  if (t.state === 'awaiting') return `${refOrId(t)} is already waiting for something.`;
  if (t.runActive || t.state === 'working' || t.state === 'queued') return 'Claude is still working on it. Wait for the run to finish.';
  if (!(DEPLOY_AFTER_STATES as readonly string[]).includes(t.state) || !t.prNumber) return `${refOrId(t)} isn't ready to deploy, so it can't be set to deploy after another task.`;
  return null;
}

// "Send back after": a follow-up stored on the task (tasks.send_after) while it sits in Awaiting; it is sent
// on the task's own branch when every listed task is Live. `prevState` is where the task goes back to.
export interface SendAfter {
  ids: number[];
  criterion?: AfterCriterion;
  text: string;
  prevState: string;
  at: string;
}

export const sendAfterLine = (ids: number[], criterion?: AfterCriterion): string => `Follow-up waits for ${idsText(ids)}${criterion === 'after_merged' ? ' to be merged' : criterion === 'after_in_feature' ? ' to be merged into the feature' : ''}`;
export const sendBouncedNote = (why: string): string => `Follow-up not sent: ${why}. Check it, then send it again.`;

// Why a task can't be given a follow-up that waits: it needs a branch and nothing running or waiting on it.
export function cannotSendAfter(t: { id: number; state: string; runActive: boolean }, ids: number[]): string | null {
  if (!ids.length) return 'Say which tasks the follow-up should wait for.';
  if (ids.includes(t.id)) return `${refOrId(t)} can't wait for itself.`;
  if (t.state === 'awaiting') return `${refOrId(t)} is already waiting for something.`;
  if (t.state === 'backlog') return `${refOrId(t)} hasn't started, so there is nothing to follow up on.`;
  if (t.state === 'merged') return `${refOrId(t)} is already merged. Start a new task instead.`;
  if (t.runActive || t.state === 'working' || t.state === 'queued') return 'Claude is still working on it. Send the follow-up without "after", it queues behind the run.';
  return null;
}
