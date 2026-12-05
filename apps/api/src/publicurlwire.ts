import { pool } from './db.js';
import { config } from './config.js';
import { onboard } from './onboard.js';
import { storeContract } from './contractwire.js';
import { listProjects, updateProject } from './repos/projects.js';
import { notify, formatTitle, pushBody } from './notify.js';
import { planPublicUrl, type PublicUrlRecord } from './publicurl.js';

const KEY = 'public_url';

async function read(): Promise<PublicUrlRecord | null> {
  const r = await pool.query<{ value: PublicUrlRecord }>('SELECT value FROM instance_settings WHERE key = $1', [KEY]);
  return r.rows[0]?.value ?? null;
}
const write = (v: PublicUrlRecord) => pool.query(
  `INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
  [KEY, JSON.stringify(v)],
);

/**
 * Sweep step. The first time it only remembers the address. When `PUBLIC_URL` differs from the remembered one it re-syncs every
 * project (repo secrets, workflow, webhook, contract), one at a time; projects that fail are tried again next sweep, and the
 * address is recorded as moved only when all are done. A test copy or preview never touches GitHub.
 */
export async function sweepPublicUrl(): Promise<number> {
  if (config.isPreview || config.environment !== 'production' || !config.publicUrl) return 0;
  const projects = (await listProjects()).filter((p) => p.enabled);
  const plan = planPublicUrl(await read(), config.publicUrl, projects.map((p) => p.id));
  if (plan.action === 'none') return 0;
  if (plan.action === 'remember') { await write({ url: plan.url }); return 0; }
  const done = new Set(plan.done);
  const failed: string[] = [];
  for (const p of projects) {
    if (done.has(p.id)) continue;
    try {
      const result = await onboard({ owner: p.repoOwner, name: p.repoName }, p.extraSecrets);
      await updateProject(p.id, { defaultBranch: result.defaultBranch, onboardedAt: new Date(), workflowDropped: result.dropped });
      await storeContract(p, { contract: result.contract, names: result.workflowNames, webhookId: result.webhookId });
      done.add(p.id);
    } catch (err) {
      failed.push(p.name);
      console.error(`public url: re-sync of ${p.name} failed`, err);
    }
  }
  const prev = await read();
  if (!failed.length) {
    await write({ url: plan.to });
    console.warn(`public url moved from ${plan.from ?? 'unknown'} to ${plan.to}: ${done.size} project(s) re-synced`);
    await notify(formatTitle({ project: 'OpenPocket' }, 'Moved to the new address'), pushBody(`OpenPocket now answers on ${plan.to} and ${done.size} project(s) were re-synced to it.`, 'Add the connector again at the new address.'), config.publicUrl).catch(() => undefined);
    return 0;
  }
  await write({ url: prev?.url ?? plan.from ?? plan.to, target: plan.to, done: [...done] });
  await notify(formatTitle({ project: 'OpenPocket' }, 'Re-sync pending'), pushBody(`These projects could not be moved to ${plan.to}: ${failed.join(', ')}.`, 'Re-sync them from Projects; the sweep also tries again.'), config.publicUrl).catch(() => undefined);
  return failed.length;
}
