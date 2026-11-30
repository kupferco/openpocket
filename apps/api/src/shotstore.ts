import { config } from './config.js';

// Cloud Storage bucket for screenshots (SCREENSHOT_BUCKET), with a lifecycle rule that deletes
// objects after some days: they only matter during review. Plain REST with the Cloud Run service
// account's token, so no extra dependency. Without a bucket the feature is off.

let cached: { token: string; until: number } | null = null;

async function token(): Promise<string> {
  if (process.env.GCS_ACCESS_TOKEN) return process.env.GCS_ACCESS_TOKEN;
  if (cached && cached.until > Date.now()) return cached.token;
  const r = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!r.ok) throw new Error(`No Cloud Storage access (${r.status})`);
  const j = (await r.json()) as { access_token: string; expires_in: number };
  cached = { token: j.access_token, until: Date.now() + (j.expires_in - 60) * 1000 };
  return j.access_token;
}

export const shotsEnabled = (): boolean => !!config.screenshotBucket && !config.isPreview;

export async function putShot(object: string, bytes: Buffer): Promise<void> {
  const r = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${config.screenshotBucket}/o?uploadType=media&name=${encodeURIComponent(object)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'image/png' }, body: new Uint8Array(bytes),
  });
  if (!r.ok) throw new Error(`Upload failed (${r.status})`);
}

export async function getShot(object: string): Promise<Buffer | null> {
  const r = await fetch(`https://storage.googleapis.com/storage/v1/b/${config.screenshotBucket}/o/${encodeURIComponent(object)}?alt=media`, { headers: { Authorization: `Bearer ${await token()}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}
