// Task links and Ready from the preview host (OP #553, plan #475 task 7). Pure: what a task's preview is, given whether its project is
// served, whether the host is online and what state the version is in. Nothing here touches the database or the network.
// A preview is built in one place (plan Q8): on the warm host when the project is served and the host is online, else on GitHub.
import { safePath, switcherUrl } from './previewaddress.js';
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
}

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
  return { source: 'none', ready: false, reason: `The preview is starting ${where}, about 40 seconds` };
}

// The link "Try the preview" opens: the fixed address with the version and the route preselected. No token: a browser without a
// cookie is sent through /api/projects/:id/preview-open, which signs it in.
export function hostLink(i: { label: string; domain: string; taskNumber: number | string; path?: string | null }): string {
  return switcherUrl({ label: i.label, domain: i.domain, taskNumber: i.taskNumber, path: safePath(i.path ?? null) });
}

// Is this stored preview URL one of the host's fixed addresses (so it must go when the host is offline)?
export function isHostLink(url: string | null | undefined, domain: string | null | undefined): boolean {
  if (!url || !domain) return false;
  try { return new URL(url).hostname.toLowerCase().endsWith(`.${domain.trim().toLowerCase().replace(/^\.+|\.+$/g, '')}`); } catch { return false; }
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
