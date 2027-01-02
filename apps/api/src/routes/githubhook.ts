import { Router } from 'express';
import { config } from '../config.js';
import { validSignature } from '../ghsignature.js';
import { pgQueueStore, processWebhookQueue } from '../webhookqueuewire.js';
import { hookSecret } from '../webhooksetup.js';
import { logDelivery } from '../contractwire.js';

// GitHub webhook (App events and task events, see githubwebhook.ts), signed with
// GITHUB_WEBHOOK_SECRET. Optional: without the secret the endpoint answers 404 and the workflow
// callbacks plus the sweep keep working. The route verifies and parses; the delivery is saved and answered at once, then `webhookqueue.ts` processes it in order.
export const githubHook = Router();

githubHook.post('/', async (req, res) => {
  const raw = req.body as Buffer;
  if (!config.githubWebhookSecret && !config.encryptionKey) {
    res.status(404).json({ error: 'Not set up' });
    return;
  }
  if (!Buffer.isBuffer(raw)) {
    res.status(401).json({ error: 'Bad signature' });
    return;
  }
  // The body is parsed first only to find which repo's secret to check; nothing in it is trusted before the signature passes.
  let payload: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    res.status(400).json({ error: 'Bad JSON' });
    return;
  }
  const [owner, name] = String(payload?.repository?.full_name ?? '').split('/');
  const sig = req.header('x-hub-signature-256');
  // OP #612: a per-project secret for the webhook OpenPocket made on the repo, or the instance-wide one (OpenPocket's own repo, the App).
  const perProject = Boolean(owner && name && config.encryptionKey && validSignature(hookSecret(config.encryptionKey, { owner, name }), raw, sig));
  const ok = perProject
    || (config.githubWebhookSecret && validSignature(config.githubWebhookSecret, raw, sig));
  if (!ok) {
    res.status(401).json({ error: 'Bad signature' });
    return;
  }
  const event = String(req.header('x-github-event') ?? '');
  const delivery = req.header('x-github-delivery') ?? null;
  if (event === 'ping' || config.isPreview) {
    await logDelivery(event, payload, delivery, event === 'ping' ? 'ping answered' : 'preview: not handled');
    res.json({ ok: true });
    return;
  }
  // OP #642: save first, answer GitHub at once, process in the background in arrival order (webhookqueue.ts).
  try {
    const saved = await pgQueueStore.save({ event, delivery, repo: owner && name ? `${owner}/${name}` : null, payload, viaRepoHook: perProject });
    res.status(200).json({ ok: true, queued: true, ...(saved.duplicate ? { duplicate: true } : {}) });
    if (!saved.duplicate) void processWebhookQueue().catch((err) => console.error('webhook queue failed', err));
  } catch (err) {
    console.error('github webhook could not be saved', event, err);
    // Not saved: a 500 makes GitHub show the delivery as failed so it can be redelivered; the sweep catches up either way.
    res.status(500).json({ error: (err as Error).message });
  }
});
