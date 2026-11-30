// Kept free of local imports: config.ts needs it, and config must load first.
import { createHmac } from 'node:crypto';

// True only for a preview build that was given the secret. Every other
// environment (production, staging, viber-staging, anything unknown) is off,
// whatever else is set.
export function previewLoginEnabled(env: string, password: string | undefined): boolean {
  return env === 'preview' && !!password;
}

// The test password of a preview. The secret viber-preview-test-password wins
// when it is mounted. Without it the password is derived from the preview's own
// ENCRYPTION_KEY, which every preview already has, so the test login no longer
// depends on a secret only the owner can create (that missing secret is why
// previews kept showing the normal login). Previews hold fake data only.
// Anything but a preview gets undefined.
export function previewTestPassword(env: string, secret: string | undefined, encryptionKey: string, previewId: string): string | undefined {
  if (env !== 'preview') return undefined;
  if (secret) return secret;
  if (!encryptionKey) return undefined;
  return createHmac('sha256', encryptionKey).update(`preview-test-login:${previewId}`).digest('hex').slice(0, 32);
}
