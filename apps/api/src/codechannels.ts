import { config } from './config.js';

// Where an enhanced-security code can be sent (OP T33). One small interface so another channel
// (WhatsApp, later) is a new entry here, not a change in notify.ts.
// Single mode: ntfy. Multi (hosted) mode: email through Resend, ntfy as the fallback.

export type CodeChannelName = 'email' | 'ntfy';
export interface CodeMessage { title: string; body: string; link?: string | undefined }
export interface CodeDestination { topic?: string | undefined; email?: string | undefined }

export interface CodeChannel {
  name: CodeChannelName;
  ready: boolean;
  notReady: string; // plain words put above the code when it falls back to ntfy
  failed: string;
  send(msg: CodeMessage, dest: CodeDestination): Promise<void>;
}

export const emailChannel = (dest: CodeDestination): CodeChannel => ({
  name: 'email',
  ready: Boolean(config.resendApiKey && config.notifyFrom && dest.email),
  notReady: !dest.email
    ? "You have no email address saved, so the code came here instead.\n\n"
    : "Email isn't set up on this server, so the code came here instead.\n\n",
  failed: "The email didn't go through, so the code came here instead.\n\n",
  async send(msg, d) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.notifyFrom, to: [d.email], subject: msg.title, text: msg.link ? `${msg.body}\n\n${msg.link}` : msg.body }),
    });
    // Status only: the response and request carry the code.
    if (!res.ok) throw new Error(`Resend answered ${res.status}`);
  },
});

const ntfyChannel: CodeChannel = {
  name: 'ntfy',
  ready: true,
  notReady: '',
  failed: '',
  async send() { throw new Error('ntfy is sent by notify.ts'); },
};

export function codeChannelFor(dest: CodeDestination, userId?: number | null): CodeChannel {
  if (config.mode === 'single' || !userId) return ntfyChannel;
  return emailChannel(dest);
}
