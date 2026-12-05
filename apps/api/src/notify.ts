import { config } from './config.js';
import { DELETED_TASK, idRef } from './taskref.js';
import { destinationFor } from './notifychannels.js';
import { codeChannelFor, type CodeChannelName } from './codechannels.js';

// Two optional channels: ntfy for a phone push (free, no account needed),
// Resend for email. Each is used only if configured; failures are logged,
// never thrown, because a missed ping must not fail a task.

// A task's notification reads: number, project, what happened, what to do.
// Title "OP-15 Demo Ledger: Preview ready", body "<one plain sentence>\n<next step>".
// Never brief text. Without a task it is "Project — status". All pushes build their title here.
export interface Subject {
  project: string;
  taskId?: number | null;
  /** The per-project ref (OP-12), what people see and say; without it the global id is shown as #n. */
  ref?: string | null;
  taskTitle?: string | null; // kept for callers; no longer part of the push title
}

export function formatTitle(s: Subject, status: string): string {
  if (s.ref) return `${s.ref} ${s.project}: ${status}`;
  if (s.taskId && idRef(s.taskId) !== DELETED_TASK) return `${idRef(s.taskId)} ${s.project}: ${status}`;
  return `${s.project} — ${status}`;
}

// HTTP headers are ASCII; ntfy reads RFC 2047 "=?UTF-8?B?...?=" for the rest.
function headerSafe(v: string): string {
  const clean = v.replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

// Each channel is configured from the environment only. One log line per channel, once.
const logged = new Set<string>();
function skipped(channel: string, vars: string): void {
  if (logged.has(channel)) return;
  logged.add(channel);
  console.log(`Notifications: ${channel} skipped, not configured (set ${vars}).`);
}

// userId picks that user's own channels in multi mode; single mode always uses NTFY_TOPIC.
export async function notify(subject: string, body: string, link?: string, userId?: number | null): Promise<void> {
  if (config.isPreview) return; // previews never send anything
  const dest = await destinationFor(userId).catch((err) => {
    console.error('notification channels failed', err);
    return null;
  });
  if (!dest) return;
  await Promise.all([push(dest.topic, subject, body, link), email(dest.email, subject, body, link)]);
}

async function push(topic: string | undefined, subject: string, body: string, link?: string): Promise<void> {
  if (!topic) { skipped('push', 'NTFY_TOPIC'); return; }
  try {
    await fetch(`${config.ntfyServer}/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        ...(config.ntfyToken ? { Authorization: `Bearer ${config.ntfyToken}` } : {}),
        Title: headerSafe(subject),
        ...(link ? { Click: link, Actions: `view, Open, ${link}` } : {}),
      },
      body,
    });
  } catch (err) {
    console.error('ntfy failed', err);
  }
}

async function email(to: string | undefined, subject: string, body: string, link?: string): Promise<void> {
  if (!config.resendApiKey || !to || !config.notifyFrom) {
    skipped('email', 'RESEND_API_KEY, NOTIFY_EMAIL and NOTIFY_FROM');
    return;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: config.notifyFrom,
        to: [to],
        subject,
        text: link ? `${body}\n\n${link}` : body,
      }),
    });
    if (!res.ok) console.error('Resend failed', res.status, await res.text());
  } catch (err) {
    console.error('Resend failed', err);
  }
}

// One plain email (invites). True when Resend accepted it; false when email is not set up or it failed. Never logs the address.
export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  if (!config.resendApiKey || !config.notifyFrom) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.notifyFrom, to: [to], subject, text }),
    });
    if (!res.ok) console.error('Resend failed', res.status);
    return res.ok;
  } catch {
    console.error('Resend failed');
    return false;
  }
}

// A confirmation code goes ONLY here: one message, and unlike notify() it throws when nothing
// went out, so the caller can refuse the action. The channel comes from codechannels.ts: email
// (Resend) in multi mode, ntfy in single mode; if the user's channel can't carry it, ntfy with a
// plain-words notice. Nothing here logs the message body, the code or the address.
export async function sendCodePush(title: string, body: string, link?: string, userId?: number | null, code?: string): Promise<CodeChannelName> {
  if (config.isPreview) throw new Error('previews cannot send notifications');
  const dest = await destinationFor(userId);
  let notice = '';
  const channel = code ? codeChannelFor(dest, userId) : null;
  if (channel && channel.name !== 'ntfy') {
    if (!channel.ready) {
      notice = channel.notReady;
    } else {
      try {
        await channel.send({ title, body, link }, dest);
        return channel.name;
      } catch (err) {
        console.error(`${channel.name} code failed, using ntfy:`, (err as Error).message.replace(/\d{4,}/g, '#'));
        notice = channel.failed;
      }
    }
  }
  if (!dest.topic) throw new Error('ntfy is not configured');
  const res = await fetch(`${config.ntfyServer}/${encodeURIComponent(dest.topic)}`, {
    method: 'POST',
    headers: {
      ...(config.ntfyToken ? { Authorization: `Bearer ${config.ntfyToken}` } : {}),
      Title: headerSafe(title),
      Priority: 'high',
      Tags: 'lock',
      ...(link ? { Click: link } : {}),
    },
    body: notice + body,
  });
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
  return 'ntfy';
}

// The push body: one plain sentence on what happened, then the short next step.
export function pushBody(summary: string, action?: string | null): string {
  const one = summary.replace(/\s+/g, ' ').trim();
  return action ? `${one}\n${action.trim()}` : one;
}
