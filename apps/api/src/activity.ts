import { formatTitle, notify, pushBody } from './notify.js';
import { getProject } from './repos/projects.js';
import { getTask } from './repos/tasks.js';
import { isTaskArchived, type StatusKey } from './status.js';
import { getPrefs, shouldPush, type OptionalClass } from './notifyprefs.js';
import { decidePush } from './notifyrules.js';
import { getLayeredSettings } from './repos/settings.js';
import { taskOwnerId } from './repos/owners.js';
import { addActivity, type ActivityKind } from './repos/activity.js';

export interface Announcement {
  projectId: number;
  taskId?: number | null;
  /** OP #750: who the push goes to when there is no task (a feature's owner). A task's owner is found from `taskId`. */
  ownerUserId?: number | null;
  kind: ActivityKind;
  title: string;
  // What the push says after the project/task identifier, e.g. "Preview ready". Defaults to `title`.
  status?: string;
  body?: string;
  // Push wording: one plain sentence and the short next step. Without them the push is `body` cut to its first sentence.
  summary?: string;
  action?: string;
  link?: string | null;
  // The stages the task must still be in when the push goes out (status keys). If it has moved on, the push is dropped.
  needs?: StatusKey[];
  // The notification setting that governs this push (live, risky_kind, draft_deleted); none means always on.
  pushClass?: OptionalClass;
  // Never pushed in the default mode (automatic results, plan merges); only Strict sends it.
  quietByDefault?: boolean;
}

// Why a push must not go out for this task right now, from the task as loaded at send time; null when it may.
// Archived tasks are dropped without a feed note (they update quietly). A round running means the task is
// in flux again, and `needs` names the stages the push was meant for.
export function pushDropReason(
  t: { archived: boolean; runActive: boolean; statusKey: StatusKey; statusLabel: string },
  needs?: StatusKey[],
): { quiet: boolean; reason: string } | null {
  if (t.archived) return { quiet: true, reason: 'the task is archived' };
  if (t.runActive) return { quiet: false, reason: 'a round is running' };
  if (needs?.length && !needs.includes(t.statusKey)) return { quiet: false, reason: `the task moved on (now "${t.statusLabel}")` };
  return null;
}

// An automatic round (conflict send-back, resolver, scheduled release) pushes nothing unless it failed,
// which lands the task in Needs action. The event stays in the feed.
export function quietAutoRound(origin: 'owner' | 'auto', end: { failed: boolean }): boolean {
  return origin === 'auto' && !end.failed;
}

// Records an event for the web feed and, if `push`, sends it as a
// notification with the same wording. Recording never fails the caller: a
// missing feed row must not fail a task.
// The status words after "#n Title:": the given status, or the title with the project and task name taken off.
function statusOf(e: Announcement, project: string, taskTitle: string): string {
  if (e.status) return e.status;
  const t = e.title.replace(`${project}: `, '').replace(taskTitle, '').replace(/\s+/g, ' ').trim();
  return t || e.title;
}

export async function announce(e: Announcement, wantPush = false): Promise<void> {
  const prefs = await getPrefs();
  let push = shouldPush(wantPush, prefs, e.pushClass, e.quietByDefault);
  // A task's entry opens with its number and title (the same line in the feed and on the phone).
  let title = e.title;
  let userId: number | null = null;
  try {
    const project = await getProject(e.projectId);
    const task = e.taskId ? await getTask(e.taskId) : null;
    if (project && task) title = formatTitle({ project: project.name, taskId: task.number, ref: task.ref, taskTitle: task.title }, statusOf(e, project.name, task.title));
    else if (project && push) title = formatTitle({ project: project.name }, e.status ?? e.title);
    // OP #750: the owner of the task (or the feature) is told; the project's user only when there is no owner.
    userId = (e.ownerUserId ?? (task ? await taskOwnerId(task.id) : null)) ?? project?.userId ?? null;
    // R-D: the lifecycle table decides (quiet states, "tell me when it goes live"); the older class settings only matter in the rest.
    const layered = project ? await getLayeredSettings(project.id, task?.id) : null;
    push = decidePush({
      wanted: wantPush, strict: prefs.strict, kind: e.kind, state: task?.state ?? null, prodState: task?.prodState ?? null,
      notifyLive: layered?.settings.notify_live === true, quietByDefault: e.quietByDefault, legacy: push,
    }).push;
  } catch (err) {
    console.error('notification title failed', err);
  }
  // Check the state at send time, not when the event was triggered: the task may have moved on since.
  let drop: ReturnType<typeof pushDropReason> = null;
  if (push && e.taskId) {
    const t = await getTask(e.taskId).catch(() => null);
    if (t) drop = pushDropReason({ archived: isTaskArchived(t), runActive: t.runActive, statusKey: t.status.key, statusLabel: t.status.label }, e.needs);
  }
  try {
    const { ownerUserId: _o, status: _status, summary: _summary, action: _action, needs: _needs, pushClass: _pc, quietByDefault: _q, ...row } = e;
    await addActivity({ ...row, title, pushed: push && !drop });
    // Audit line for a dropped push, so a missing notification can be traced.
    if (drop && !drop.quiet) {
      await addActivity({ projectId: e.projectId, taskId: e.taskId, kind: 'info', title: `${title} (not pushed)`, body: `Not pushed: ${drop.reason}.`, pushed: false });
    }
  } catch (err) {
    console.error('activity failed', err);
  }
  if (!push || drop) return;
  await notify(title, e.summary ? pushBody(e.summary, e.action) : firstSentence(e.body ?? ''), e.link ?? undefined, userId);
}

// Fallback for pushes that give no summary: the first sentence only, never a pasted block.
function firstSentence(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  const m = flat.match(/^.{1,160}?[.!?](\s|$)/);
  return (m ? m[0] : flat.slice(0, 160)).trim();
}

// An owner's follow-up that pushed commits is announced once, when the task settles: Ready for you once checks
// and the preview are done, Needs action if they fail. Null while it is still checking or deploying.
export function settleOutcome(statusKey: StatusKey): 'ready' | 'needs_action' | null {
  if (statusKey === 'ready' || statusKey === 'plan') return 'ready';
  if (statusKey === 'fixing' || statusKey === 'diagnose' || statusKey === 'redeploy' || statusKey === 'manual' || statusKey === 'blocked') return 'needs_action';
  return null;
}
