import { createHmac, timingSafeEqual } from 'node:crypto';

// GitHub's `X-Hub-Signature-256` over the raw body. Constant-time.
export function validSignature(secret: string, raw: Buffer | string, header: string | undefined): boolean {
  if (!secret || !header?.startsWith('sha256=')) return false;
  const want = createHmac('sha256', secret).update(raw).digest();
  const got = Buffer.from(header.slice(7), 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}
