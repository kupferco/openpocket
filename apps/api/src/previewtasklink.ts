// Task links and Ready from the preview host (OP #553, plan #475 task 7). Pure: what a task's preview is, given whether its project is
// served, whether the host is online and what state the version is in. Nothing here touches the database or the network.
// A preview is built in one place (plan Q8): on the warm host when the project is served and the host is online, else on GitHub.
import type { SlotState } from './previewhost.js';

export type PreviewSource = 'host' | 'github' | 'none';
export interface HostPreview {
  source: PreviewSource;
  // Ready for you: the host's version is warm and on the branch head, or the GitHub preview exists.
  ready: boolean;
  // One plain sentence for the card while it is not ready.
  reason: string | null;
}

export interface HostPreviewInput {
  served: boolean;
  hostOnline: boolean;
  slot: SlotState | null;
  slotSha: string | null;
  headSha: string | null;
  githubUrl: string | null;
  hostName?: string;
  // OP #820: when the version was first listed without a warm slot (ms) and now; past 3 minutes it is a failure, not "starting".
  waitingSince?: number | null;
  now?: number;
}
export const STARTING_LIMIT_MS = 3 * 60_000;

export function hostPreview(i: HostPreviewInput): HostPreview {
  const github: HostPreview = i.githubUrl ? { source: 'github', ready: true, reason: null } : { source: 'none', ready: false, reason: null };
  // Not served, or the host is offline: today's preview (the fallback). Never Ready without a link.
  if (!i.served || !i.hostOnline) return github;
  const where = i.hostName ? `on ${i.hostName}` : 'on the preview host';
  const onHead = !i.slotSha || !i.headSha || i.slotSha === i.headSha;
  if (i.slot === 'warm' && onHead) return { source: 'host', ready: true, reason: null };
  // The GitHub preview of an older run is still a link to look at while the host catches up.
  if (i.githubUrl) return { source: 'github', ready: true, reason: null };
  if (i.slot === 'warm') return { source: 'none', ready: false, reason: `The preview ${where} is catching up with the latest commit` };
  if (i.slot === 'failed') return { source: 'none', ready: false, reason: `The preview could not start ${where}` };
  const waited = i.waitingSince != null && i.now != null ? i.now - i.waitingSince : 0;
  if (waited >= STARTING_LIMIT_MS) return { source: 'none', ready: false, reason: i.slot ? `The preview did not start ${where} in ${Math.round(waited / 60_000)} minutes. Try again, or use the GitHub preview` : `No preview slot was made ${where} in ${Math.round(waited / 60_000)} minutes. The machine may be asleep or busy; try again` };
  if (!i.slot) return { source: 'none', ready: false, reason: `No preview slot exists yet ${where}; it is waiting to be started` };
  return { source: 'none', ready: false, reason: `The preview is starting ${where}${waited >= 60_000 ? ` (${Math.round(waited / 60_000)} min so far)` : ', about 40 seconds'}` };
}

// The repo variable OPENPOCKET_PREVIEW_HOST: "1" while the host serves the project and is online, "0" otherwise. The workflows skip
// the GitHub preview build only for "1"; offline flips it to "0" so the fallback builds one.
export const PREVIEW_HOST_VARIABLE = 'OPENPOCKET_PREVIEW_HOST';
export const previewHostValue = (served: boolean, online: boolean): '1' | '0' => (served && online ? '1' : '0');

// A host that has been silent this long counts as offline for the fallback (a short blip must not flip every task).
export const OFFLINE_AFTER_MS = 3 * 60_000;
export function hostOnline(i: { tunnelUp: boolean; lastSeenAt: number | null; now: number }): boolean {
  return i.tunnelUp && i.lastSeenAt !== null && i.now - i.lastSeenAt < OFFLINE_AFTER_MS;
}
