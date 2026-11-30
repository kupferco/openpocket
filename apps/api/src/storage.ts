import { config } from './config.js';

// Cloud Storage over its JSON API with the Cloud Run service account (metadata server token):
// no extra dependency. Unset SKETCH_BUCKET (local, previews) and artifacts are simply not stored.
// The bucket also carries a lifecycle rule (scripts/deploy.sh) as a backstop to the sweep.

export const storageEnabled = (): boolean => !!config.sketchBucket && !config.isPreview;

let cached: { token: string; until: number } | null = null;
async function token(): Promise<string> {
  if (cached && cached.until > Date.now() + 60_000) return cached.token;
  const r = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  if (!r.ok) throw new Error(`No Google credentials for storage (${r.status})`);
  const j = (await r.json()) as { access_token: string; expires_in: number };
  cached = { token: j.access_token, until: Date.now() + j.expires_in * 1000 };
  return j.access_token;
}

export async function putObject(key: string, data: Buffer, contentType: string): Promise<void> {
  const r = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${config.sketchBucket}/o?uploadType=media&name=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': contentType },
    body: new Uint8Array(data),
  });
  if (!r.ok) throw new Error(`Storage upload failed (${r.status})`);
}

export async function getObject(key: string): Promise<Buffer | null> {
  const r = await fetch(`https://storage.googleapis.com/storage/v1/b/${config.sketchBucket}/o/${encodeURIComponent(key)}?alt=media`, {
    headers: { Authorization: `Bearer ${await token()}` },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Storage read failed (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}

export async function deleteObject(key: string): Promise<void> {
  const r = await fetch(`https://storage.googleapis.com/storage/v1/b/${config.sketchBucket}/o/${encodeURIComponent(key)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${await token()}` },
  });
  if (!r.ok && r.status !== 404) throw new Error(`Storage delete failed (${r.status})`);
}
